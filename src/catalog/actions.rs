//! Validation of the parameters a client submits for a catalog action, and their mapping
//! to `ARG_*` environment variables and stdin.

use crate::catalog::{ActionSpec, AppPackage};
use anyhow::{Result, bail, ensure};
use std::collections::BTreeMap;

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
    /// The selected version/tag used for ARMILORE_APP_VERSION and release-tag lookup.
    pub selected_version: String,
    /// Some(true) after install/upgrade succeeds, Some(false) after uninstall.
    pub installed_hint: Option<bool>,
}

pub fn prepare_action(
    package: &AppPackage,
    action: &ActionSpec,
    params: &BTreeMap<String, String>,
) -> Result<PreparedAction> {
    ensure!(!package.id.is_empty(), "package id is empty");
    for key in params.keys() {
        ensure!(
            action.fields.iter().any(|field| &field.key == key),
            "unknown parameter: {key}"
        );
    }

    let mut env = BTreeMap::new();
    let mut passwords = Vec::new();
    let mut has_password = false;
    let mut total = 0usize;
    let mut selected_version = package
        .versions
        .first()
        .cloned()
        .unwrap_or_else(|| package.version.clone());

    for field in &action.fields {
        ensure!(
            !field.key.is_empty()
                && field.key.len() <= 64
                && field
                    .key
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_'),
            "invalid action field key"
        );
        ensure!(
            matches!(
                field.kind.as_str(),
                "text" | "password" | "select" | "multiple" | "directory"
            ),
            "unsupported field type: {}",
            field.kind
        );

        let mut value = params.get(&field.key).cloned().unwrap_or_default();
        if value.is_empty()
            && let Some(default) = &field.default
        {
            value = default.clone();
        }
        if value.is_empty() && field.required && field.version_default {
            value = package
                .versions
                .first()
                .cloned()
                .unwrap_or_else(|| package.version.clone());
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
            if !field.options.is_empty() {
                ensure!(
                    field.options.iter().any(|option| option == &value),
                    "invalid value for {}",
                    field.key
                );
            }
            if let Some(pattern) = &field.pattern {
                // Catalog patterns use Go's `^(pattern)$` convention (see the
                // app-store validator). Anchor explicitly: Regex::is_match is
                // a substring search and would otherwise accept e.g. "abc1def"
                // for a digits-only port field.
                let anchored = format!("^(?:{pattern})$");
                let regex = regex_automata::meta::Regex::new(&anchored)
                    .map_err(|err| anyhow::anyhow!("invalid pattern for {}: {err}", field.key))?;
                ensure!(regex.is_match(&value), "invalid value for {}", field.key);
            }
            if field.choices.as_deref() == Some("catalog/versions") {
                ensure!(
                    package.versions.iter().any(|version| version == &value),
                    "invalid value for {}",
                    field.key
                );
            }
        }

        if (field.key == "version" || field.key == "tag") && !value.is_empty() {
            selected_version = value.clone();
        }

        if field.kind == "password" {
            has_password = true;
            passwords.push(value);
        } else if !value.is_empty() {
            env.insert(format!("ARG_{}", field.key.to_ascii_uppercase()), value);
        }
    }

    let stdin = if has_password {
        let mut payload = passwords.join("\n");
        payload.push('\n');
        Some(payload)
    } else {
        None
    };
    let installed_hint = match action.id.as_str() {
        "install" | "upgrade" => Some(true),
        "uninstall" => Some(false),
        _ => None,
    };

    Ok(PreparedAction {
        env,
        stdin,
        selected_version,
        installed_hint,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::{ActionField, AppPreference};
    use std::collections::HashMap;

    fn package() -> AppPackage {
        AppPackage {
            id: "dbx".into(),
            name: "DBX".into(),
            version: "1.0.0".into(),
            versions: vec!["0.6.83".into()],
            group: "container".into(),
            kind: "native".into(),
            deployment: "container".into(),
            homepage: String::new(),
            description: HashMap::new(),
            capabilities: vec![],
            actions: vec![],
            installed: false,
            state: "not_installed".into(),
            actual: String::new(),
            update: String::new(),
            has_logo: false,
            preference: AppPreference::default(),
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
        let mut version = field("version", "text");
        version.required = true;
        action.fields.push(version);
        let err = prepare_action(&package(), &action, &BTreeMap::new()).unwrap_err();
        assert!(err.to_string().contains("version is required"));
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
        let prepared = prepare_action(&package(), &action, &params).unwrap();
        assert_eq!(
            prepared.env.get("ARG_USER").map(String::as_str),
            Some("alice")
        );
        assert!(!prepared.env.contains_key("ARG_PASSWORD"));
        assert_eq!(prepared.stdin.as_deref(), Some("long-password-123\n"));
        assert_eq!(prepared.installed_hint, None);
    }

    #[test]
    fn version_default_uses_catalog_version_and_marks_install() {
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

        let prepared = prepare_action(&package(), &action, &BTreeMap::new()).unwrap();
        assert_eq!(
            prepared.env.get("ARG_TAG").map(String::as_str),
            Some("0.6.83")
        );
        assert_eq!(
            prepared.env.get("ARG_PORT").map(String::as_str),
            Some("4224")
        );
        assert_eq!(prepared.selected_version, "0.6.83");
        assert_eq!(prepared.installed_hint, Some(true));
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
        assert!(prepare_action(&package(), &action, &unknown).is_err());

        let bad_option = BTreeMap::from([("bind".to_string(), "1.2.3.4".to_string())]);
        assert!(prepare_action(&package(), &action, &bad_option).is_err());

        let bad_port = BTreeMap::from([("port".to_string(), "80".to_string())]);
        assert!(prepare_action(&package(), &action, &bad_port).is_err());

        // Unanchored Regex::is_match would accept this substring match.
        let embedded_port = BTreeMap::from([("port".to_string(), "abc1234def".to_string())]);
        assert!(prepare_action(&package(), &action, &embedded_port).is_err());

        let mut versioned = ActionSpec {
            id: "install".into(),
            destructive: false,
            label: HashMap::new(),
            resource: String::new(),
            fields: vec![field("version", "select")],
        };
        versioned.fields[0].choices = Some("catalog/versions".into());
        let unknown_version = BTreeMap::from([("version".to_string(), "9.9".to_string())]);
        assert!(prepare_action(&package(), &versioned, &unknown_version).is_err());
        let known_version = BTreeMap::from([("version".to_string(), "0.6.83".to_string())]);
        assert!(prepare_action(&package(), &versioned, &known_version).is_ok());
    }
}
