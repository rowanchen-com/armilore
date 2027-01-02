//! Read and write only the settings declared by the installed workbench.

use super::{codec::Codec, directives::Document};
use crate::catalog::types::SettingFormat;
use crate::catalog::{WorkbenchSpec, WorkbenchTuneField};
use anyhow::{Result, ensure};
use std::collections::BTreeMap;

impl WorkbenchTuneField {
    fn setting(&self) -> &str {
        if self.directive.is_empty() {
            &self.key
        } else {
            &self.directive
        }
    }

    fn write(&self, content: &str, value: &str) -> Result<String> {
        let key = self.setting();
        if self.format == SettingFormat::Yaml {
            return super::yaml::write(content, key, value);
        }
        let Some(codec) = Codec::for_lines(self.format) else {
            let doc = Document::parse(content)?;
            if doc.read(&self.section, key)? == value {
                return Ok(content.to_owned());
            }
            return doc.write(&self.section, key, value);
        };
        let next = if codec.sections {
            codec.set_in(content, &self.section, key, value)
        } else {
            codec.set(content, key, value)
        };
        Ok(next)
    }
}

pub(super) fn extract_tune(
    primary: &str,
    secondary: &str,
    spec: &WorkbenchSpec,
) -> BTreeMap<String, String> {
    // Open each block document once, even when a profile exposes dozens of settings.
    let parse = |secondary_file: bool| {
        spec.tune_fields.iter().any(|field| {
            field.format == SettingFormat::Terminated
                && (field.target == "secondary") == secondary_file
        })
    };
    let main = if parse(false) {
        Document::parse(primary).ok()
    } else {
        None
    };
    let other = if parse(true) {
        Document::parse(secondary).ok()
    } else {
        None
    };
    let yaml = |source: &str, second: bool| {
        spec.tune_fields
            .iter()
            .any(|f| f.format == SettingFormat::Yaml && (f.target == "secondary") == second)
            .then(|| yaml_serde::from_str::<serde_json::Value>(source).ok())
            .flatten()
    };
    let first_yaml = yaml(primary, false);
    let second_yaml = yaml(secondary, true);
    spec.tune_fields
        .iter()
        .map(|field| {
            let (source, doc) = if field.target == "secondary" {
                (secondary, other.as_ref())
            } else {
                (primary, main.as_ref())
            };
            let key = field.setting();
            let value = match Codec::for_lines(field.format) {
                Some(codec) if codec.sections => codec.get_in(source, &field.section, key),
                Some(codec) => codec.get(source, key),
                None if field.format == SettingFormat::Yaml => {
                    let config = if field.target == "secondary" {
                        &second_yaml
                    } else {
                        &first_yaml
                    };
                    config
                        .as_ref()
                        .and_then(|root| super::yaml::read(root, key))
                        .unwrap_or_default()
                }
                None => doc
                    .and_then(|d| d.read(&field.section, key).ok())
                    .unwrap_or_default()
                    .to_owned(),
            };
            (field.key.clone(), value)
        })
        .collect()
}

pub(super) fn apply_tune_changes(
    primary: &str,
    secondary: &str,
    values: &BTreeMap<String, String>,
    spec: &WorkbenchSpec,
) -> Result<(String, String)> {
    let mut main = primary.to_string();
    let mut other = secondary.to_string();
    for (key, value) in values {
        let field = spec
            .tune_fields
            .iter()
            .find(|f| &f.key == key)
            .ok_or_else(|| anyhow::anyhow!("undeclared setting: {key}"))?;
        let text = if field.target == "secondary" {
            &mut other
        } else {
            &mut main
        };
        *text = field.write(text, value)?;
    }
    ensure!(
        main != primary || other != secondary,
        "no supported settings have changed"
    );
    Ok((main, other))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::CatalogService;
    use std::fs;
    use std::path::{Path, PathBuf};

    struct TempTestDir(PathBuf);
    impl TempTestDir {
        fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "armilore-test-{prefix}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn declarative_workbench_app_works_without_rust_changes() {
        let dir = TempTestDir::new("container");
        let layout = crate::config::Layout::new(dir.path());
        let catalog_dir = layout.appstore_dir().join("apps");
        let valkey_dir = catalog_dir.join("valkey");
        crate::catalog::fixture_release(&valkey_dir, "8.0");
        fs::write(valkey_dir.join("run.sh"), "#!/bin/sh\n").unwrap();
        fs::write(
            valkey_dir.join("data.yml"),
            r#"schema_version: 1
compatibility: { min_panel: "0.0.1", architectures: [amd64, arm64] }
lifecycle: {verify: installed}
actions: [{id: install}]
id: valkey
name: Valkey
version: "8.0"
group: database
kind: container
deployment: container
capabilities: [container]
workbench:
  config_path: ${ARMILORE_ROOT}/docker/apps/${ARMILORE_INSTANCE_NAME}/conf/valkey.conf
  log_path: ${ARMILORE_ROOT}/docker/apps/${ARMILORE_INSTANCE_NAME}/logs/valkey.log
  tune_fields:
    - key: maxmemory
      directive: maxmemory
      format: directive
    - key: tcp_keepalive
      directive: tcp-keepalive
      format: directive
"#,
        )
        .unwrap();

        let manifest = CatalogService::checked_manifest("valkey", &valkey_dir).unwrap();
        let spec = manifest.raw.workbench.unwrap();
        let conf = "port 6379\nmaxmemory 256mb\ntcp-keepalive 300\n";
        let extracted = extract_tune(conf, "", &spec);
        assert_eq!(
            extracted.get("maxmemory").map(String::as_str),
            Some("256mb")
        );
        assert_eq!(
            extracted.get("tcp_keepalive").map(String::as_str),
            Some("300")
        );

        let mut next = BTreeMap::new();
        next.insert("maxmemory".to_string(), "512mb".to_string());
        next.insert("tcp_keepalive".to_string(), "120".to_string());
        let (updated, _) = apply_tune_changes(conf, "", &next, &spec).unwrap();
        assert!(updated.contains("maxmemory 512mb"));
        assert!(updated.contains("tcp-keepalive 120"));
    }
}
