//! Create-time mounts use --mount to avoid creating a directory for a missing file.
use super::{Action, storage::source, valid_name};
use crate::config::Layout;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, path::Path};

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Mount {
    volume: String,
    bind: String,
    mount: String,
    readonly: bool,
    propagation: String,
    no_copy: bool,
    tmpfs_mib: Option<u32>,
    tmpfs_mode: String,
}

fn absolute(path: &str) -> bool {
    path.len() <= 4096
        && !path.chars().any(char::is_control)
        && path
            .strip_prefix('/')
            .is_some_and(|s| s.split('/').all(|part| !matches!(part, "" | "." | "..")))
}

// Docker parses each --mount argument as a CSV record, including the key prefix.
fn field(key: &str, value: &str) -> String {
    if value.contains([',', '"']) {
        format!("\"{key}={}\"", value.replace('"', "\"\""))
    } else {
        format!("{key}={value}")
    }
}

impl Mount {
    // Consume only mounts already validated by append_mounts and check_mount_sources.
    pub(super) fn engine_spec(&self) -> Result<Value> {
        let mut entry = json!({"Target":self.mount,"ReadOnly":self.readonly});
        if let Some(size) = self.tmpfs_mib {
            entry["Type"] = json!("tmpfs");
            entry["TmpfsOptions"] = json!({"SizeBytes":u64::from(size) * 1_048_576});
            if !self.tmpfs_mode.is_empty() {
                entry["TmpfsOptions"]["Mode"] = json!(u32::from_str_radix(&self.tmpfs_mode, 8)?);
            }
        } else if !self.bind.is_empty() {
            entry["Type"] = json!("bind");
            entry["Source"] = json!(self.bind);
            if !self.propagation.is_empty() {
                entry["BindOptions"] = json!({"Propagation":self.propagation});
            }
        } else {
            entry["Type"] = json!("volume");
            entry["Source"] = json!(self.volume);
            entry["VolumeOptions"] = json!({"NoCopy":self.no_copy});
        }
        Ok(entry)
    }

    fn spec(&self) -> Result<String> {
        ensure!(absolute(&self.mount), "invalid container mount path");
        ensure!(
            self.tmpfs_mib.is_some() || self.tmpfs_mode.is_empty(),
            "tmpfs mode requires a memory mount"
        );
        let mut fields = if let Some(size) = self.tmpfs_mib {
            ensure!(
                self.volume.is_empty()
                    && self.bind.is_empty()
                    && self.propagation.is_empty()
                    && !self.no_copy,
                "invalid tmpfs source"
            );
            ensure!((1..=16_777_216).contains(&size), "invalid tmpfs size");
            let mut options = vec![
                "type=tmpfs".to_owned(),
                format!("tmpfs-size={}", u64::from(size) * 1_048_576),
            ];
            let mode = &self.tmpfs_mode;
            if !mode.is_empty() {
                ensure!(
                    (3..=4).contains(&mode.len()) && mode.bytes().all(|c| matches!(c, b'0'..=b'7')),
                    "invalid octal tmpfs mode"
                );
                options.push(format!("tmpfs-mode={mode}"));
            }
            options
        } else if self.bind.is_empty() {
            ensure!(
                valid_name(&self.volume) && self.propagation.is_empty(),
                "invalid named volume"
            );
            vec!["type=volume".to_owned(), field("src", &self.volume)]
        } else {
            ensure!(
                self.volume.is_empty() && !self.no_copy && absolute(&self.bind),
                "invalid host mount source"
            );
            ensure!(
                matches!(
                    self.propagation.as_str(),
                    "" | "private" | "rprivate" | "shared" | "rshared" | "slave" | "rslave"
                ),
                "invalid mount propagation"
            );
            vec!["type=bind".to_owned(), field("src", &self.bind)]
        };
        fields.push(field("dst", &self.mount));
        if self.readonly {
            fields.push("readonly".to_owned());
        }
        if self.no_copy {
            fields.push("volume-nocopy".to_owned());
        }
        if !self.propagation.is_empty() {
            fields.push(field("bind-propagation", &self.propagation));
        }
        Ok(fields.join(","))
    }
}

impl Action {
    pub(super) fn append_mounts(&self, args: &mut Vec<String>) -> Result<()> {
        let single = (!self.volume.is_empty() || !self.mount.is_empty()).then(|| Mount {
            volume: self.volume.clone(),
            mount: self.mount.clone(),
            ..Default::default()
        });
        ensure!(
            self.mounts.len() + usize::from(single.is_some()) <= 64,
            "too many mounts"
        );
        let mut destinations = HashSet::new();
        for mount in self.mounts.iter().chain(single.iter()) {
            ensure!(
                destinations.insert(&mount.mount),
                "duplicate container mount path"
            );
            args.extend(["--mount".into(), mount.spec()?]);
        }
        Ok(())
    }

    // Only the executor knows the selected host's filesystem. Never create missing sources.
    pub(super) fn check_mount_sources(&self, layout: &Layout, remote: bool) -> Result<()> {
        for mount in self.mounts.iter().filter(|m| !m.bind.is_empty()) {
            let path = source(layout, &mount.bind, remote, false)
                .with_context(|| format!("cannot resolve mount for {}", mount.mount))?;
            ensure!(
                path == Path::new(&mount.bind),
                "select the real host path without symlinks"
            );
            let metadata = path.metadata()?;
            ensure!(
                metadata.is_file() || metadata.is_dir(),
                "select a file or directory"
            );
            ensure!(
                metadata.is_dir() || mount.propagation.is_empty(),
                "mount propagation requires a directory"
            );
            for reserved in [layout.panel_dir(), layout.backup_dir.as_path()] {
                let reserved = reserved
                    .canonicalize()
                    .unwrap_or_else(|_| reserved.to_owned());
                ensure!(
                    !path.starts_with(&reserved) && !reserved.starts_with(&path),
                    "cannot mount panel or backup data"
                );
            }
            ensure!(
                ![
                    "/proc",
                    "/dev",
                    "/sys",
                    "/run",
                    "/var/run",
                    "/var/lib/docker",
                    "/var/lib/containerd"
                ]
                .iter()
                .any(|p| path.starts_with(p) || Path::new(p).starts_with(&path)),
                "cannot mount a host runtime directory"
            );
        }
        Ok(())
    }
}
