//! Explicit runtime privileges. One Linux capability or device per entry.
//! Never accept raw docker flags, paths outside /dev or host device directories.
use super::CreateOptions;
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::collections::BTreeSet;

const CAPABILITIES: &str = "CHOWN DAC_OVERRIDE DAC_READ_SEARCH FOWNER FSETID KILL SETGID SETUID SETPCAP LINUX_IMMUTABLE NET_BIND_SERVICE NET_BROADCAST NET_ADMIN NET_RAW IPC_LOCK IPC_OWNER SYS_MODULE SYS_RAWIO SYS_CHROOT SYS_PTRACE SYS_PACCT SYS_ADMIN SYS_BOOT SYS_NICE SYS_RESOURCE SYS_TIME SYS_TTY_CONFIG MKNOD LEASE AUDIT_WRITE AUDIT_CONTROL SETFCAP MAC_OVERRIDE MAC_ADMIN SYSLOG WAKE_ALARM BLOCK_SUSPEND AUDIT_READ PERFMON BPF CHECKPOINT_RESTORE";

fn device(path: &str) -> bool {
    path.len() <= 256
        && path
            .strip_prefix("/dev/")
            .is_some_and(|p| p.split('/').all(super::super::valid_name))
}

impl CreateOptions {
    pub(super) fn devices_json(&self) -> Result<Vec<Value>> {
        ensure!(self.devices.len() <= 32, "too many devices");
        let mut targets = BTreeSet::new();
        let mut list = Vec::new();
        for row in &self.devices {
            let mut parts = row.split(':');
            let from = parts.next().unwrap_or_default();
            let to = parts.next().unwrap_or(from);
            let mode = parts.next().unwrap_or("rwm");
            ensure!(
                parts.next().is_none()
                    && device(from)
                    && device(to)
                    && targets.insert(to)
                    && matches!(mode, "r" | "w" | "m" | "rw" | "rm" | "wm" | "rwm"),
                "invalid or duplicate device"
            );
            list.push(json!({"PathOnHost":from,"PathInContainer":to,"CgroupPermissions":mode}));
        }
        Ok(list)
    }

    pub(super) fn append_access(&self, args: &mut Vec<String>) -> Result<()> {
        if self.privileged {
            ensure!(
                !self.no_new_privileges
                    && !self.drop_caps
                    && self.cap_drop.is_empty()
                    && self.cap_add.is_empty()
                    && self.devices.is_empty(),
                "privileged conflicts with restricted device/capability flags"
            );
            args.push("--privileged".into());
        }
        let mut seen = BTreeSet::new();
        for (flag, values) in [("--cap-add", &self.cap_add), ("--cap-drop", &self.cap_drop)] {
            for cap in values {
                ensure!(
                    CAPABILITIES
                        .split_ascii_whitespace()
                        .any(|c| c == cap.as_str())
                        && seen.insert(cap),
                    "invalid or duplicate Linux capability"
                );
                args.extend([flag.into(), cap.clone()]);
            }
        }
        self.devices_json()?;
        for entry in &self.devices {
            args.extend(["--device".into(), entry.clone()]);
        }
        Ok(())
    }
}
