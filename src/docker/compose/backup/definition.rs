//! Use the normalized Compose model to identify data, but edit only the
//! original file. Never persist interpolated credentials from "config".
use super::{
    Manifest, Mount, Value, field,
    source::{Source, relative},
    valid_name,
};
use anyhow::{Context, Result, ensure};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

pub(super) async fn resolve(file: &Path, name: &str, yaml: &str) -> Result<Value> {
    let text = super::super::invoke_document(
        file,
        &file.with_file_name(".env"),
        name,
        &["config", "--format", "json"],
        Some(yaml),
    )
    .await?;
    serde_json::from_str(&text).context("Compose did not return a valid project model")
}

pub(super) fn mounts(model: &Value) -> Result<BTreeMap<String, Vec<Mount>>> {
    let mut groups = BTreeMap::new();
    for (service, spec) in model["services"]
        .as_object()
        .context("missing Compose services")?
    {
        ensure!(valid_name(service), "invalid service name");
        let mut mounts = Vec::new();
        for m in spec["volumes"].as_array().into_iter().flatten() {
            let volume = match field(m, "type")? {
                "bind" => false,
                "volume" => true,
                "tmpfs" => continue,
                _ => anyhow::bail!("unsupported Compose mount in {service}"),
            };
            let key = field(m, "source")
                .with_context(|| format!("declare a source for {service} persistent data"))?;
            let source = if volume {
                let name = field(&model["volumes"][key], "name")?;
                ensure!(valid_name(name), "invalid volume in {service}");
                name
            } else {
                key
            };
            mounts.push(Mount {
                source: source.into(),
                volume,
                target: field(m, "target")?.into(),
                writable: m["read_only"] != true,
            });
        }
        mounts.sort_by(|a, b| a.target.cmp(&b.target));
        ensure!(
            mounts
                .windows(2)
                .all(|pair| pair[0].target != pair[1].target),
            "duplicate mount destination in {service}"
        );
        groups.insert(service.clone(), mounts);
    }
    ensure!(!groups.is_empty(), "no active services in Compose file");
    Ok(groups)
}

pub(super) fn health_dependencies(model: &Value, service: &str) -> Vec<String> {
    model["services"][service]["depends_on"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, rule)| rule["condition"] == "service_healthy" && rule["required"] != false)
        .map(|(name, _)| name.clone())
        .collect()
}

pub(super) fn start_order(model: &Value) -> Result<Vec<String>> {
    let specs = model["services"]
        .as_object()
        .context("missing Compose services")?;
    let mut pending = specs.keys().cloned().collect::<BTreeSet<_>>();
    let mut order = Vec::new();
    while !pending.is_empty() {
        let next = pending
            .iter()
            .find(|name| {
                specs
                    .get(name.as_str())
                    .and_then(|s| s["depends_on"].as_object())
                    .is_none_or(|deps| deps.keys().all(|d| !pending.contains(d)))
            })
            .context("cyclic service dependencies")?
            .clone();
        pending.remove(&next);
        order.push(next);
    }
    Ok(order)
}

fn split_short(short: &str) -> Option<(&str, &str)> {
    // Defaults in ${VAR:-path} contain a colon. Skip the interpolation
    // when matching a literal target in the source document.
    let mut nesting = 0u32;
    for (index, c) in short.char_indices() {
        match c {
            '{' => nesting += 1,
            '}' => nesting = nesting.saturating_sub(1),
            ':' if nesting == 0 => return Some((&short[..index], &short[index + 1..])),
            _ => {}
        }
    }
    None
}

fn target(entry: &Value) -> Option<&str> {
    if let Some(short) = entry.as_str() {
        return split_short(short)?.1.split(':').next();
    }
    entry["target"].as_str()
}

impl Manifest {
    pub(crate) fn sources(&self, token: &str) -> Vec<String> {
        self.storage
            .extras
            .iter()
            .enumerate()
            .map(|(i, extra)| {
                if extra.volume {
                    format!("armilore-restore-{token}-{i}")
                } else {
                    format!(".armilore-data-{token}-{i}")
                }
            })
            .collect()
    }

    fn source(&self, item: &Mount, sources: &[String]) -> Result<String> {
        if !item.volume
            && let Ok(path) = Path::new(&item.source).strip_prefix(&self.root)
        {
            if path.as_os_str().is_empty() {
                return Ok(".".into());
            }
            let path = path.to_str().context("invalid project path")?;
            ensure!(
                relative(path) && !path.contains(':'),
                "use a simple relative project bind"
            );
            return Ok(format!("./{path}"));
        }
        let i = self
            .storage
            .extras
            .iter()
            .position(|e| e.volume == item.volume && e.source == item.source)
            .context("mount missing from archive")?;
        let new = sources.get(i).context("missing recovered source")?;
        Ok(if item.volume {
            new.clone()
        } else {
            format!("./{new}")
        })
    }

    pub(super) fn rewrite(&self, source: Source, name: &str, sources: &[String]) -> Result<String> {
        let mut yaml = source.yaml;
        ensure!(
            source.digest == self.document,
            "archived Compose files do not match their index"
        );
        if !yaml["name"].is_null() {
            yaml["name"] = Value::String(name.into());
        }
        let mut definitions = serde_json::Map::new();
        let entries = yaml["services"]
            .as_object_mut()
            .context("missing Compose services")?;
        ensure!(
            entries.len() == self.services.len(),
            "activate all Compose profiles before backup"
        );
        for (service, spec) in entries {
            let mounts = self
                .services
                .get(service)
                .context("unknown service in archive")?;
            spec.as_object_mut()
                .context("invalid Compose service")?
                .remove("container_name");
            let mut remaining = mounts
                .iter()
                .map(|m| (m.target.clone(), m))
                .collect::<BTreeMap<_, _>>();
            for entry in spec
                .get_mut("volumes")
                .and_then(Value::as_array_mut)
                .into_iter()
                .flatten()
            {
                if entry["type"] == "tmpfs" {
                    continue;
                }
                let dest = target(entry)
                    .context("use an explicit mount target")?
                    .to_owned();
                let mount = remaining
                    .remove(&dest)
                    .context("use literal Compose mount destinations")?;
                let source = self.source(mount, sources)?;
                let replacement = if mount.volume {
                    let key = if let Some(short) = entry.as_str() {
                        split_short(short).context("missing volume")?.0
                    } else {
                        field(entry, "source")?
                    };
                    ensure!(valid_name(key), "declare a named volume in {service}");
                    let mapping = serde_json::json!({"external":true,"name":source});
                    if let Some(other) = definitions.insert(key.into(), mapping.clone()) {
                        ensure!(other == mapping, "ambiguous volume mapping");
                    }
                    key.to_string()
                } else {
                    source
                };
                if let Some(short) = entry.as_str() {
                    let (_, tail) = split_short(short).context("missing mount source")?;
                    *entry = Value::String(format!("{replacement}:{tail}"));
                } else {
                    entry["source"] = Value::String(replacement);
                }
            }
            ensure!(
                remaining.is_empty(),
                "not all {service} mounts can be relocated"
            );
        }
        if !definitions.is_empty() || yaml.get("volumes").is_some() {
            yaml["volumes"] = Value::Object(definitions);
        }
        let text = yaml_serde::to_string(&yaml)?;
        ensure!(
            text.len() <= 256 * 1024,
            "restored Compose file exceeds the editor limit"
        );
        Ok(text)
    }

    pub(crate) async fn relocate(&self, root: &Path, name: &str, sources: &[String]) -> Result<()> {
        ensure!(
            self.schema == 1 && self.root.is_absolute(),
            "unknown Compose backup format"
        );
        let file = root.join("compose.yaml");
        let text = self.rewrite(Source::load(&file).await?, name, sources)?;
        crate::ops::write_atomic(&file, text.as_bytes())?;
        let current = mounts(&resolve(&file, name, &text).await?)?;
        let mut expected = self.services.clone();
        for mounts in expected.values_mut() {
            for m in mounts {
                let source = self.source(m, sources)?;
                m.source = if m.volume {
                    source
                } else {
                    let path = root.join(source);
                    let actual = path.canonicalize()?;
                    ensure!(
                        actual.starts_with(root),
                        "restored mount leaves the project"
                    );
                    actual.to_str().context("invalid restored path")?.to_owned()
                };
            }
        }
        ensure!(
            current == expected,
            "restored Compose model did not resolve to the new data sources"
        );
        Ok(())
    }
}
