//! Creation-only process, resolver and shutdown options.
use super::CreateOptions;
use crate::docker::MAX_STOP_SECONDS;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{collections::HashSet, net::IpAddr};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Limit {
    pub(super) name: String,
    pub(super) soft: i64,
    pub(super) hard: i64,
}

pub(crate) fn hostname(value: &str) -> bool {
    value.len() <= 253
        && value.split('.').all(|part| {
            (1..=63).contains(&part.len())
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}

fn valid_stop_signal(signal: &str) -> bool {
    if let Ok(n) = signal.parse::<u8>() {
        return (1..=64).contains(&n);
    }
    // Docker accepts Linux signal names with or without SIG. Its named
    // real-time signals split at RTMIN+15 / RTMAX-14.
    let name = signal.strip_prefix("SIG").unwrap_or(signal);
    for (prefix, max) in [("RTMIN+", 15), ("RTMAX-", 14)] {
        if let Some(offset) = name.strip_prefix(prefix) {
            return !offset.starts_with('0')
                && offset.bytes().all(|c| c.is_ascii_digit())
                && offset.parse::<u8>().is_ok_and(|n| n <= max);
        }
    }
    [
        "ABRT", "ALRM", "BUS", "CHLD", "CLD", "CONT", "FPE", "HUP", "ILL", "INT", "IO", "IOT",
        "KILL", "PIPE", "POLL", "PROF", "PWR", "QUIT", "SEGV", "STKFLT", "STOP", "SYS", "TERM",
        "TRAP", "TSTP", "TTIN", "TTOU", "URG", "USR1", "USR2", "VTALRM", "WINCH", "XCPU", "XFSZ",
        "RTMIN", "RTMAX",
    ]
    .contains(&name)
}

impl CreateOptions {
    pub(super) fn append_runtime(&self, args: &mut Vec<String>) -> Result<()> {
        if self.no_new_privileges {
            args.extend(["--security-opt".into(), "no-new-privileges=true".into()]);
        }
        if self.drop_caps {
            args.extend(["--cap-drop".into(), "ALL".into()]);
        }
        if let Some(seconds) = self.stop_timeout {
            ensure!(
                seconds <= MAX_STOP_SECONDS,
                "stop timeout must be 0 to {MAX_STOP_SECONDS} seconds"
            );
            args.extend(["--stop-timeout".into(), seconds.to_string()]);
        }
        if !self.stop_signal.is_empty() {
            let signal = self.stop_signal.to_ascii_uppercase();
            ensure!(valid_stop_signal(&signal), "invalid stop signal");
            args.extend(["--stop-signal".into(), signal]);
        }
        ensure!(self.extra_hosts.len() <= 64, "too many host aliases");
        let mut hosts = HashSet::new();
        for item in &self.extra_hosts {
            let (name, raw) = item.split_once('=').context("expected hostname=address")?;
            let name = name.trim().to_ascii_lowercase();
            ensure!(hostname(&name), "invalid host alias");
            let address = match raw.trim() {
                "host-gateway" => "host-gateway".to_owned(),
                ip => ip.parse::<IpAddr>().context("invalid host IP")?.to_string(),
            };
            let pair = format!("{name}={address}");
            ensure!(hosts.insert(pair.clone()), "duplicate host alias");
            args.extend(["--add-host".into(), pair]);
        }
        let mut names = HashSet::new();
        for limit in &self.ulimits {
            let Limit { name, soft, hard } = limit;
            ensure!(
                super::ULIMITS.contains(&name.as_str()) && names.insert(name),
                "unknown or duplicate ulimit"
            );
            ensure!(
                *soft >= -1 && (*hard == -1 || (*soft >= 0 && soft <= hard)),
                "invalid soft or hard resource limit"
            );
            args.extend(["--ulimit".into(), format!("{name}={soft}:{hard}")]);
        }
        Ok(())
    }
}
