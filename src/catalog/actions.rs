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

/// Expand only the root placeholder of an installation directory. Other fields
/// (including passwords and Compose expressions) must remain literal.
pub(super) fn resolved_actions(actions: &[ActionSpec], root: &str) -> Vec<ActionSpec> {
    let mut resolved = actions.to_vec();
    for action in resolved.iter_mut().filter(|a| a.id == "install") {
        for field in &mut action.fields {
            if field.key == "site_dir"
                && let Some(path) = &mut field.default
            {
                *path = path.replace("${ARMILORE_ROOT}", root);
            }
        }
    }
    resolved
}

impl ActionSpec {
    // Older single-admin recipes called this initialization secret "password".
    // Only migrate it into an immutable secret slot, never into text or env.
    pub(crate) fn accepts_legacy_password(&self) -> bool {
        self.id == "install"
            && self.fields.iter().all(|f| f.key != "password")
            && self
                .fields
                .iter()
                .any(|f| f.key == "root_username" && f.install_only)
            && self
                .fields
                .iter()
                .any(|f| f.key == "root_password" && f.kind == "password" && f.install_only)
    }

    pub(crate) fn migrate_install_params(&self, params: &mut BTreeMap<String, String>) {
        if self.accepts_legacy_password()
            && !params.contains_key("root_password")
            && let Some(secret) = params.remove("password")
        {
            params.insert("root_password".into(), secret);
        }
    }

    pub(crate) fn can_reuse_upgrade(&self, edit_compose: bool) -> bool {
        self.id == "upgrade"
            && !edit_compose
            && self.fields.iter().all(ActionField::is_release_selector)
    }

    pub(crate) fn needs_installed_version(&self) -> bool {
        matches!(self.id.as_str(), "upgrade" | "rebuild" | "rollback")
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
            cname.len() <= 128 && crate::docker::valid_name(cname),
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
            && (cfg.cpu_quota == 0.0 || cfg.cpu_quota >= 0.01)
            && cfg.cpu_quota <= max_cpu_cores.max(1.0),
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

    ensure!(
        cfg.remark.chars().count() <= 255 && !cfg.remark.chars().any(char::is_control),
        "invalid instance remark"
    );
    if cfg.cpu_shares != 0 {
        ensure!(
            (2..=262_144).contains(&cfg.cpu_shares),
            "invalid cpu_shares"
        );
        extra.insert("ARMILORE_CPU_SHARES".into(), cfg.cpu_shares.to_string());
    }
    if cfg.blkio_weight != 0 {
        ensure!(
            (10..=1000).contains(&cfg.blkio_weight),
            "invalid blkio_weight"
        );
        extra.insert("ARMILORE_BLKIO_WEIGHT".into(), cfg.blkio_weight.to_string());
    }
    let unit = match cfg.memory_unit.to_ascii_uppercase().as_str() {
        "G" | "GB" => "G",
        "M" | "MB" => "M",
        _ => bail!("invalid memory_unit"),
    };
    ensure!(
        cfg.memory_limit.is_finite() && (cfg.memory_limit == 0.0 || cfg.memory_limit >= 0.01),
        "invalid memory_limit"
    );
    let mem_mb = if unit == "G" {
        cfg.memory_limit * 1024.0
    } else {
        cfg.memory_limit
    };
    ensure!(
        mem_mb <= max_memory_mb.ceil(),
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
    ensure!(
        !content.trim().is_empty(),
        "docker-compose.yml cannot be empty"
    );
    ensure!(
        content.len() <= 256 * 1024,
        "docker-compose.yml is too large"
    );
    // Validate the exact document that will be saved. Leading indentation is significant.
    let value: yaml_serde::Value =
        yaml_serde::from_str(content).map_err(|e| anyhow::anyhow!("invalid compose YAML: {e}"))?;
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
    /// Catalog release directory and numeric APP_IMAGE_TAG value.
    pub selected_version: String,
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

pub fn prepare_action(
    package: &AppPackage,
    action: &ActionSpec,
    version: &str,
    params: &BTreeMap<String, String>,
) -> Result<PreparedAction> {
    ensure!(!package.id.is_empty(), "package id is empty");
    match action.id.as_str() {
        "modules-apply" => ensure!(
            package.capabilities.iter().any(|c| c == "web.modules")
                && params.contains_key("modules"),
            "expected a module selection on a capable engine"
        ),
        "extension-install" | "extension-uninstall" => {
            let name = params.get("extension").map_or("", String::as_str);
            ensure!(
                package
                    .capabilities
                    .iter()
                    .any(|c| c == "runtime.extensions")
                    && super::capabilities::valid_extension(name)
                    && package
                        .extensions
                        .as_ref()
                        .is_some_and(|c| !c.core.iter().any(|n| n == name)),
                "expected an unlocked extension or a PIE vendor/package"
            );
        }
        "extensions-apply" => ensure!(
            package
                .capabilities
                .iter()
                .any(|c| c == "runtime.extensions"),
            "missing extension capability"
        ),
        _ => {}
    }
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
                "text" | "password" | "select" | "multiselect"
            ),
            "unsupported field type: {}",
            field.kind
        );

        let mut value = params.get(&field.key).cloned().unwrap_or_default();
        let multi = field.kind == "multiselect";
        if value.is_empty()
            && (!multi || !params.contains_key(&field.key))
            && let Some(default) = &field.default
        {
            value = default.clone();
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
                ensure!(
                    value.bytes().all(|c| c.is_ascii_digit()),
                    "invalid port number"
                );
                let port = value
                    .parse::<u16>()
                    .ok()
                    .filter(|&p| p > 0)
                    .ok_or_else(|| anyhow::anyhow!("{} must be between 1 and 65535", field.key))?;
                ensure!(ports.insert(port), "duplicate host port {port}");
            }
            if multi {
                super::capabilities::check_selection(
                    field,
                    &value,
                    version,
                    package.extensions.as_ref(),
                )?;
            } else if !field.options.is_empty() {
                ensure!(
                    field.options.iter().any(|option| option == &value),
                    "invalid value for {}",
                    field.key
                );
            }
            if let Some(pattern) = &field.pattern {
                let regex = compile_field_pattern(&field.key, pattern)?;
                ensure!(regex.is_match(&value), "invalid value for {}", field.key);
            }
        }

        if field.kind == "password" {
            has_password = true;
            passwords.push(value);
        } else if multi || !value.is_empty() {
            env.insert(format!("ARG_{}", field.key.to_ascii_uppercase()), value);
        }
    }

    if action.id == "extensions-apply" {
        let preset = package
            .extensions
            .as_ref()
            .and_then(|catalog| {
                catalog
                    .presets_for(version)
                    .into_iter()
                    .find(|p| params.get("preset") == Some(&p.id))
            })
            .ok_or_else(|| anyhow::anyhow!("unknown or incompatible extension preset"))?;
        let selection = preset.extensions.join(",");
        ensure!(
            selection.len() <= MAX_PARAM_LEN,
            "extension preset too large"
        );
        env.insert("ARG_EXTENSIONS".into(), selection);
    }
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
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::types::{ActionField, CompatibilitySpec, LifecycleSpec};
    use std::collections::HashMap;

    fn package() -> AppPackage {
        AppPackage {
            extensions: None,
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
    fn ports_and_advanced_limits_have_one_contract() {
        let install = ActionSpec {
            id: "install".into(),
            destructive: false,
            label: HashMap::new(),
            resource: String::new(),
            fields: vec![field("port", "text"), field("alternate_port", "text")],
        };
        let pair = |port: &str| {
            prepare_action(
                &package(),
                &install,
                "0.6.83",
                &BTreeMap::from([
                    ("port".to_owned(), "9000".to_owned()),
                    ("alternate_port".to_owned(), port.to_owned()),
                ]),
            )
        };
        assert_eq!(pair("65535").unwrap().env["ARG_ALTERNATE_PORT"], "65535");
        for invalid in ["9000", "0", "65536", "+443", "443/tcp"] {
            assert!(pair(invalid).is_err());
        }
        let mut cfg: ContainerAdvancedConfig = serde_json::from_str("{}").unwrap();
        let env = |c: &ContainerAdvancedConfig| prepare_container_advanced(c, 2.0, 2048.0);
        assert!(!env(&cfg).unwrap().contains_key("ARMILORE_CPU_SHARES"));
        cfg.cpu_shares = 1024;
        cfg.blkio_weight = 100;
        assert_eq!(env(&cfg).unwrap()["ARMILORE_CPU_SHARES"], "1024");
        assert_eq!(env(&cfg).unwrap()["ARMILORE_BLKIO_WEIGHT"], "100");
        cfg.blkio_weight = 9;
        assert!(env(&cfg).is_err());
        cfg.blkio_weight = 0;
        cfg.cpu_shares = 262145;
        assert!(env(&cfg).is_err());
    }

    #[test]
    fn multi_selection_distinguishes_empty_from_absent() {
        let mut modules = field("modules", "multiselect");
        modules.options = vec!["a".into(), "b".into()];
        modules.default = Some("b".into());
        let install = ActionSpec {
            id: "install".into(),
            destructive: false,
            label: HashMap::new(),
            resource: String::new(),
            fields: vec![modules],
        };
        let prepare = |p| prepare_action(&package(), &install, "0.6.83", &p);
        assert_eq!(prepare(BTreeMap::new()).unwrap().env["ARG_MODULES"], "b");
        for value in ["", "a,b"] {
            let p = BTreeMap::from([("modules".into(), value.into())]);
            assert_eq!(prepare(p).unwrap().env["ARG_MODULES"], value);
        }
        for value in ["x", "a,a", "a,", "test/other"] {
            assert!(prepare(BTreeMap::from([("modules".into(), value.into())])).is_err());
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
            fields: vec![field("tag", "select")],
        };
        versioned.fields[0].choices = Some("catalog/versions".into());
        let duplicate = BTreeMap::from([("tag".to_string(), "0.6.83".to_string())]);
        assert!(prepare_action(&package(), &versioned, "0.6.83", &duplicate).is_err());
        assert!(prepare_action(&package(), &versioned, "9.9", &BTreeMap::new()).is_err());
        let prepared = prepare_action(&package(), &versioned, "1.0.0", &BTreeMap::new()).unwrap();
        assert_eq!(prepared.selected_version, "1.0.0");
        assert!(!prepared.env.contains_key("ARG_TAG"));
    }
}
