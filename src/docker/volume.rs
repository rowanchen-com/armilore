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
            "cifs" => {
                let IpAddr::V4(addr) = self.address.context("provide the SMB server IPv4")? else {
                    anyhow::bail!("CIFS requires IPv4");
                };
                let share = self.export.trim_start_matches('/');
                ensure!(
                    super::valid_name(share) && self.mount_options.len() <= 512,
                    "invalid SMB share or options"
                );
                // Docker stores driver options in plaintext and exposes them in inspect.
                // Support guest shares without accepting a credential in the option list.
                let mut mount = format!("o=addr={addr},guest");
                for opt in self
                    .mount_options
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let (key, value) = opt.split_once('=').unwrap_or((opt, ""));
                    ensure!(
                        match key {
                            "uid" | "gid" => value.parse::<u32>().is_ok(),
                            "dir_mode" | "file_mode" =>
                                matches!(u16::from_str_radix(value, 8), Ok(0..=0o777)),
                            "vers" => matches!(value, "2.1" | "3.0" | "3.02" | "3.1.1"),
                            _ => matches!(
                                opt,
                                "ro" | "rw"
                                    | "nosuid"
                                    | "nodev"
                                    | "noexec"
                                    | "nounix"
                                    | "noperm"
                                    | "seal"
                            ),
                        },
                        "unsupported SMB option"
                    );
                    mount.push(',');
                    mount.push_str(opt);
                }
                args.extend([
                    "--opt".into(),
                    "type=cifs".into(),
                    "--opt".into(),
                    format!("device=//{addr}/{share}"),
                    "--opt".into(),
                    mount,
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
