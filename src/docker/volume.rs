//! Named volumes use Docker's local driver. Remote paths are resolved on the target node.
mod inventory;
pub(crate) mod project;
mod snapshots;
mod switch;
mod transfer;
pub(super) use inventory::{detail, list, measure, verify_remove};
pub(super) use snapshots::list as list_snapshots;
pub(super) use switch::Swap;
pub(super) use transfer::{execute, validate};

use super::append_pairs;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::net::IpAddr;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct VolumeOptions {
    kind: String,
    labels: Vec<String>,
    address: Option<IpAddr>,
    export: String,
    mount_options: String,
    size: Option<u32>,
}

impl VolumeOptions {
    pub(super) fn create(&self, name: &str) -> Result<Vec<String>> {
        let mut args = vec![
            "volume".into(),
            "create".into(),
            "--driver".into(),
            "local".into(),
        ];
        match self.kind.as_str() {
            "" | "local" => {}
            "tmpfs" => {
                let size = self.size.context("provide a tmpfs size")?;
                ensure!((1..=16_777_216).contains(&size), "invalid tmpfs size");
                args.extend([
                    "--opt".into(),
                    "type=tmpfs".into(),
                    "--opt".into(),
                    "device=tmpfs".into(),
                    "--opt".into(),
                    format!("o=size={size}m"),
                ]);
            }
            "nfs" | "nfs4" => {
                let addr = self.address.context("provide the NFS server IP")?;
                let export = &self.export;
                ensure!(
                    export.starts_with('/')
                        && export.len() <= 4096
                        && !export.contains(',')
                        && !export.chars().any(char::is_control),
                    "invalid NFS export"
                );
                let mut mount = format!("o=addr={addr}");
                if !self.mount_options.is_empty() {
                    ensure!(
                        self.mount_options.len() <= 1024,
                        "too many NFS mount options"
                    );
                    for part in self.mount_options.split(',').map(str::trim) {
                        let key = part.split('=').next().unwrap_or_default();
                        ensure!(
                            !key.is_empty()
                                && !matches!(
                                    key,
                                    "addr" | "mountaddr" | "password" | "credentials"
                                )
                                && part
                                    .bytes()
                                    .all(|b| b.is_ascii_alphanumeric() || b"_.=-:".contains(&b)),
                            "invalid NFS option"
                        );
                        mount.push(',');
                        mount.push_str(part);
                    }
                }
                args.extend([
                    "--opt".into(),
                    format!("type={}", self.kind),
                    "--opt".into(),
                    format!("device=:{export}"),
                    "--opt".into(),
                    mount,
                ]);
            }
            _ => anyhow::bail!("unsupported volume type"),
        }
        append_pairs(&mut args, "--label", &self.labels)?;
        args.push(name.into());
        Ok(args)
    }
}
