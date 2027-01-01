//! Validation of the parameters a client submits for a catalog action, and their mapping
//! to `ARG_*` environment variables and stdin.

use crate::catalog::{ActionSpec, AppPackage, ContainerAdvancedConfig, types::ActionField};
use anyhow::{Result, bail, ensure};
use std::collections::BTreeMap;

/// Match the entire value in both action validation and the inventory picker.
pub(crate) fn compile_field_pattern(
    key: &str,
    pattern: &str,
) -> Result<regex_automata::meta::Regex> {
    regex_automata::meta::Regex::new(&format!("^(?:{pattern})$"))
        .map_err(|err| anyhow::anyhow!("invalid pattern for {key}: {err}"))
}

impl ActionField {
    pub(crate) fn is_release_selector(&self) -> bool {
        self.choices.as_deref() == Some("catalog/versions")
    }
}

impl ActionSpec {
    /// Batch submission supplies only the release. Other choices must be
    /// reusable without editing a template or dropping installed modules.
    pub(crate) fn can_reuse_upgrade(
        &self,
        params: &BTreeMap<String, String>,
        edit_compose: bool,
    ) -> bool {
        self.id == "upgrade"
            && !edit_compose
            && self.fields.iter().all(|field| match field.key.as_str() {
                "tag" | "version" => true,
                "build" => params
                    .get("build")
                    .is_none_or(|saved| field.options.contains(saved)),
                "profile" if field.kind == "multiple" => {
                    self.saved_build_profile(params).is_none_or(|saved| {
                        saved
                            .split(',')
                            .filter(|key| !key.is_empty())
                            .all(|key| field.options.iter().any(|option| option == key))
                    })
                }
                _ => false,
            })
    }

    /// Return the saved profile when it can be reviewed against the current recipe.
    pub(crate) fn saved_build_profile(&self, params: &BTreeMap<String, String>) -> Option<String> {
        self.fields.iter().find(|field| field.key == "profile")?;
        params
            .get("profile")
            .filter(|value| !value.is_empty())
            .cloned()
    }

    pub(crate) fn needs_installed_version(&self, container: bool) -> bool {
        self.resource == "version"
            || (container && matches!(self.id.as_str(), "upgrade" | "rebuild" | "rollback"))
    }
}

/// Validates container settings and maps them to `ARMILORE_*`
/// environment variables consumed by `apps/shared/scripts/container.sh`.
pub fn prepare_container_advanced(
    cfg: &ContainerAdvancedConfig,
    max_cpu_cores: f64,
    max_memory_mb: f64,
) -> Result<BTreeMap<String, String>> {
    let mut extra = BTreeMap::new();
    let cname = cfg.container_name.trim();
    if !cname.is_empty() {
        ensure!(
            cname.len() <= 128
                && cname
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-')),
            "invalid container name"
        );
        extra.insert("ARMILORE_CONTAINER_NAME".into(), cname.to_string());
    }

    let policy = cfg.restart_policy.trim();
    if !policy.is_empty() {
        ensure!(
            matches!(policy, "no" | "always" | "on-failure" | "unless-stopped"),
            "invalid restart policy: {policy}"
        );
        extra.insert("ARMILORE_RESTART_POLICY".into(), policy.to_string());
    }

    ensure!(
        cfg.cpu_quota.is_finite()
            && cfg.cpu_quota >= 0.0
            && cfg.cpu_quota <= max_cpu_cores.max(1.0) * 2.0,
        "invalid cpu_quota"
    );
    if cfg.cpu_quota > 0.0 {
        extra.insert(
            "ARMILORE_CPU_LIMIT".into(),
            format!("{:.2}", cfg.cpu_quota)
                .trim_end_matches('0')
                .trim_end_matches('.')
                .to_string(),
        );
    }

    let unit = if cfg.memory_unit.eq_ignore_ascii_case("G")
        || cfg.memory_unit.eq_ignore_ascii_case("GB")
    {
        "G"
    } else {
        "M"
    };
    ensure!(
        cfg.memory_limit.is_finite() && cfg.memory_limit >= 0.0,
        "invalid memory_limit"
    );
    let mem_mb = if unit == "G" {
        cfg.memory_limit * 1024.0
    } else {
        cfg.memory_limit
    };
    ensure!(
        mem_mb <= max_memory_mb.max(1024.0) * 2.0,
        "memory_limit exceeds host capacity"
    );
    if cfg.memory_limit > 0.0 {
        let formatted = format!("{:.2}", cfg.memory_limit)
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string();
        extra.insert("ARMILORE_MEMORY_LIMIT".into(), format!("{formatted}{unit}"));
    }

    extra.insert(
        "ARMILORE_PULL_IMAGE".into(),
        if cfg.pull_image { "1" } else { "0" }.into(),
    );
    Ok(extra)
}

/// Validates user-edited `docker-compose.yml` YAML structure before writing or saving.
pub fn validate_compose_yaml(content: &str) -> Result<()> {
    let trimmed = content.trim();
    ensure!(!trimmed.is_empty(), "docker-compose.yml cannot be empty");
    ensure!(
        trimmed.len() <= 256 * 1024,
        "docker-compose.yml is too large"
    );
    let value: yaml_serde::Value =
        yaml_serde::from_str(trimmed).map_err(|e| anyhow::anyhow!("invalid compose YAML: {e}"))?;
    let services = value
        .get("services")
        .and_then(|s| s.as_mapping())
        .ok_or_else(|| anyhow::anyhow!("docker-compose.yml must contain a services mapping"))?;
    ensure!(!services.is_empty(), "docker-compose.yml has no services");
    Ok(())
}

const MAX_PARAM_BYTES: usize = 32 * 1024;
const MAX_PARAM_LEN: usize = 4096;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PreparedAction {
    /// Non-secret action fields, mapped to the ARG_* environment variables the
    /// catalog scripts read. Secrets never enter argv or the environment.
    pub env: BTreeMap<String, String>,
    /// Password fields are sent over stdin, one per line, matching the
    /// `read -r` calls in the catalog scripts.
    pub stdin: Option<String>,
    /// Catalog release directory. A custom container image tag belongs in ARG_TAG.
    pub selected_version: String,
    pub(crate) archive_revision: Option<String>,
}

impl PreparedAction {
    /// Borrow the effective password values, including defaults. The stdin
    /// protocol forbids embedded newlines and preserves empty field positions.
    pub(super) fn secrets(&self) -> Vec<&[u8]> {
        self.stdin
            .as_deref()
            .unwrap_or_default()
            .lines()
            .filter(|value| !value.is_empty())
            .map(str::as_bytes)
            .collect()
    }
}

/// A saved selection is a draft for the very same manifest field as the
/// installer. Recheck it at submission even when it came from a template.
pub(crate) fn validate_selection(field: &ActionField, value: &str) -> Result<()> {
    ensure!(
        field.kind == "multiple"
            && !value.is_empty()
            && value.len() <= MAX_PARAM_LEN
            && !value.chars().any(char::is_control),
        "invalid selection for {}",
        field.key
    );

    let mut seen = std::collections::HashSet::new();
    ensure!(
        value.split(',').all(|item| {
            // A version constraint does not create a second package.
            let key = if field.options.is_empty() {
                item.split_once(':').map_or(item, |(name, _)| name)
            } else {
                item
            };
            !key.is_empty()
                && !(field.suggest == "workbench/extensions" && key.starts_with("builtin/"))
                && seen.insert(key)
                && (field.options.is_empty() || field.options.iter().any(|v| v == item))
        }),
        "invalid or repeated selection for {}",
        field.key
    );

    if let Some(pattern) = &field.pattern {
        let regex = compile_field_pattern(&field.key, pattern)?;
        ensure!(regex.is_match(value), "invalid value for {}", field.key);
    }
    Ok(())
}

pub fn prepare_action(
    package: &AppPackage,
    action: &ActionSpec,
    version: &str,
    params: &BTreeMap<String, String>,
) -> Result<PreparedAction> {
    ensure!(!package.id.is_empty(), "package id is empty");
    if matches!(action.id.as_str(), "install" | "upgrade") {
        ensure!(
            package.versions.iter().any(|entry| entry == version),
            "unavailable catalog release {version}"
        );
    }
    for key in params.keys() {
        ensure!(
            action
                .fields
                .iter()
                .any(|field| &field.key == key && !field.is_release_selector()),
            "unknown parameter: {key}"
        );
    }

    let mut env = BTreeMap::new();
    let mut ports = std::collections::HashSet::new();
    let mut passwords = Vec::new();
    let mut has_password = false;
    let mut total = 0usize;

    for field in &action.fields {
        // The selected version was checked above. A catalog tag is resolved
        // from its release file, separately from editable image tags.
        if field.is_release_selector() {
            continue;
        }
        ensure!(
            matches!(
                field.kind.as_str(),
                "text" | "password" | "select" | "multiple" | "directory"
            ),
            "unsupported field type: {}",
            field.kind
        );

        let mut value = params.get(&field.key).cloned().unwrap_or_default();
        if value.is_empty() {
            if field.version_default {
                value = version.to_owned();
            } else if let Some(default) = &field.default {
                value = default.clone();
            }
        }
        if value.trim().is_empty() && field.required {
            bail!("{} is required", field.key);
        }
        ensure!(
            !value.contains('\0') && !value.contains('\n') && !value.contains('\r'),
            "invalid control character in {}",
            field.key
        );
        ensure!(
            value.len() <= MAX_PARAM_LEN,
            "parameter {} is too long",
            field.key
        );
        total = total.saturating_add(value.len());
        ensure!(total <= MAX_PARAM_BYTES, "parameters are too large");

        if !value.is_empty() {
            if field.key == "port" || field.key.ends_with("_port") {
                let port = value
                    .parse::<u16>()
                    .ok()
                    .filter(|&p| p > 0)
                    .ok_or_else(|| anyhow::anyhow!("{} must be between 1 and 65535", field.key))?;
                ensure!(ports.insert(port), "duplicate host port {port}");
            }
            if field.kind == "multiple" {
                validate_selection(field, &value)?;
            } else if !field.options.is_empty() {
                ensure!(
                    field.options.iter().any(|option| option == &value),
                    "invalid value for {}",
                    field.key
                );
            }
            if field.kind != "multiple"
                && let Some(pattern) = &field.pattern
            {
                let regex = compile_field_pattern(&field.key, pattern)?;
                ensure!(regex.is_match(&value), "invalid value for {}", field.key);
            }
        }

        if field.kind == "password" {
            has_password = true;
            passwords.push(value);
        } else if !value.is_empty() {
            env.insert(format!("ARG_{}", field.key.to_ascii_uppercase()), value);
        }
    }

    ensure!(
        !env.contains_key("ARG_PROFILE")
            || env
                .get("ARG_BUILD")
                .is_some_and(|method| method == "source"),
        "optional build modules require a source build"
    );
    let stdin = if has_password {
        let mut payload = passwords.join("\n");
        payload.push('\n');
        Some(payload)
    } else {
        None
    };

    Ok(PreparedAction {
        env,
        stdin,
        selected_version: version.to_owned(),
        archive_revision: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::types::{ActionField, CompatibilitySpec, LifecycleSpec};
    use std::collections::HashMap;

    fn package() -> AppPackage {
        AppPackage {
            unavailable: None,
            fastcgi_socket: String::new(),
            id: "dbx".into(),
            name: "DBX".into(),
            version: "0.6.83".into(),
            versions: vec!["1.0.0".into(), "0.6.83".into()],
            group: "container".into(),
            kind: "container".into(),
            deployment: "container".into(),
            homepage: String::new(),
            description: HashMap::new(),
            capabilities: vec![],
            inventory: None,
            compatibility: CompatibilitySpec::default(),
            lifecycle: LifecycleSpec::default(),
            requires: vec![],
            conflicts: vec![],
            mounts: vec![],
            actions: vec![],
            installed: false,
            state: "not_installed".into(),
            service_status: String::new(),
            instance_name: "dbx".into(),
            actual: String::new(),
            port: String::new(),
            web_ui: String::new(),
            install_dir: String::new(),
            installed_at: 0,
            running_task_id: None,
            installed_count: 0,
            deep_manage: false,
            has_logo: false,
        }
    }

    fn field(key: &str, kind: &str) -> ActionField {
        ActionField {
            key: key.into(),
            kind: kind.into(),
            ..Default::default()
        }
    }

    #[test]
    fn missing_required_field_is_rejected() {
        let mut action = ActionSpec {
            id: "install".into(),
            destructive: false,
            label: HashMap::new(),
            resource: String::new(),
            fields: vec![],
        };
        let mut name = field("name", "text");
        name.required = true;
        action.fields.push(name);
        let err = prepare_action(&package(), &action, "0.6.83", &BTreeMap::new()).unwrap_err();
        assert!(err.to_string().contains("name is required"));
    }

    #[test]
    fn password_uses_stdin_and_other_fields_use_arg_env() {
        let mut action = ActionSpec {
            id: "user".into(),
            destructive: false,
            label: HashMap::new(),
            resource: String::new(),
            fields: vec![],
        };
        let mut user = field("user", "text");
        user.required = true;
        user.pattern = Some("^[a-z][a-z0-9_]{1,30}$".into());
        let mut password = field("password", "password");
        password.required = true;
        action.fields.extend([user, password]);

        let params = BTreeMap::from([
            ("user".to_string(), "alice".to_string()),
            ("password".to_string(), "long-password-123".to_string()),
        ]);
        let prepared = prepare_action(&package(), &action, "0.6.83", &params).unwrap();
        assert_eq!(
            prepared.env.get("ARG_USER").map(String::as_str),
            Some("alice")
        );
        assert!(!prepared.env.contains_key("ARG_PASSWORD"));
        assert_eq!(prepared.stdin.as_deref(), Some("long-password-123\n"));

        let mut fallback = field("fallback", "password");
        fallback.default = Some(" default ".into());
        action
            .fields
            .extend([field("optional", "password"), fallback]);
        let prepared = prepare_action(&package(), &action, "0.6.83", &params).unwrap();
        assert_eq!(
            prepared.secrets(),
            [b"long-password-123".as_slice(), b" default ".as_slice()]
        );
    }

    #[test]
    fn version_default_uses_selected_release() {
        let mut action = ActionSpec {
            id: "install".into(),
            destructive: false,
            label: HashMap::new(),
            resource: String::new(),
            fields: vec![],
        };
        let mut tag = field("tag", "text");
        tag.required = true;
        tag.version_default = true;
        let mut port = field("port", "text");
        port.required = true;
        port.default = Some("4224".into());
        action.fields.extend([tag, port]);

        let prepared = prepare_action(&package(), &action, "1.0.0", &BTreeMap::new()).unwrap();
        assert_eq!(
            prepared.env.get("ARG_TAG").map(String::as_str),
            Some("1.0.0")
        );
        assert_eq!(
            prepared.env.get("ARG_PORT").map(String::as_str),
            Some("4224")
        );
        assert_eq!(prepared.selected_version, "1.0.0");
    }

    #[test]
    fn options_pattern_and_unknown_params_are_validated() {
        let mut action = ActionSpec {
            id: "install".into(),
            destructive: false,
            label: HashMap::new(),
            resource: String::new(),
            fields: vec![],
        };
        let mut bind = field("bind", "select");
        bind.options = vec!["127.0.0.1".into(), "0.0.0.0".into()];
        let mut port = field("port", "text");
        port.pattern = Some("[1-9][0-9]{3,4}".into());
        action.fields.extend([bind, port]);

        let unknown = BTreeMap::from([("nope".to_string(), "x".to_string())]);
        assert!(prepare_action(&package(), &action, "0.6.83", &unknown).is_err());

        let bad_option = BTreeMap::from([("bind".to_string(), "1.2.3.4".to_string())]);
        assert!(prepare_action(&package(), &action, "0.6.83", &bad_option).is_err());

        let bad_port = BTreeMap::from([("port".to_string(), "80".to_string())]);
        assert!(prepare_action(&package(), &action, "0.6.83", &bad_port).is_err());

        // Unanchored Regex::is_match would accept this substring match.
        let embedded_port = BTreeMap::from([("port".to_string(), "abc1234def".to_string())]);
        assert!(prepare_action(&package(), &action, "0.6.83", &embedded_port).is_err());

        let mut versioned = ActionSpec {
            id: "install".into(),
            destructive: false,
            label: HashMap::new(),
            resource: String::new(),
            fields: vec![field("version", "select")],
        };
        versioned.fields[0].choices = Some("catalog/versions".into());
        let duplicate = BTreeMap::from([("version".to_string(), "0.6.83".to_string())]);
        assert!(prepare_action(&package(), &versioned, "0.6.83", &duplicate).is_err());
        assert!(prepare_action(&package(), &versioned, "9.9", &BTreeMap::new()).is_err());
        let prepared = prepare_action(&package(), &versioned, "1.0.0", &BTreeMap::new()).unwrap();
        assert_eq!(prepared.selected_version, "1.0.0");
        assert!(!prepared.env.contains_key("ARG_VERSION"));
    }
}
