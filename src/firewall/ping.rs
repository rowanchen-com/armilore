//! ICMP echo policy and its persisted sysctl setting.
use super::Operator;
use crate::host::set_sysctl;
use anyhow::Result;
use std::path::Path as FsPath;

pub(crate) fn ping_status() -> Option<bool> {
    match std::fs::read_to_string("/proc/sys/net/ipv4/icmp_echo_ignore_all")
        .ok()?
        .trim()
    {
        "0" => Some(true),
        "1" => Some(false),
        _ => None,
    }
}

impl Operator {
    pub(crate) async fn toggle_ping(self, enabled: bool) -> Result<()> {
        let val = if enabled { "0" } else { "1" };
        self.apply(
            "toggle",
            if enabled { "ping:on" } else { "ping:off" },
            async {
                let _system = crate::ops::lock_resource("system").await;
                let key = "net.ipv4.icmp_echo_ignore_all";
                let path = FsPath::new("/etc/sysctl.d/99-armilore-ping.conf");
                let old = std::fs::read_to_string("/proc/sys/net/ipv4/icmp_echo_ignore_all")?;
                set_sysctl(key, val).await?;
                if let Err(e) = crate::ops::write_atomic(
                    path,
                    format!("# Managed by Armilore\n{key} = {val}\n").as_bytes(),
                ) {
                    set_sysctl(key, old.trim()).await?;
                    return Err(e);
                }
                Ok(())
            },
        )
        .await
    }
}
