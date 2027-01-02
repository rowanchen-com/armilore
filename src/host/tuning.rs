//! Host settings and persistent kernel tuning. The caller holds the system
//! lock shared with NAT until the last write (or rollback) finishes.
use super::{checked_host, set_sysctl, timezone};
use crate::{ops::FileBackup, state::AppState};
use anyhow::{Result, bail, ensure};
use std::{collections::BTreeMap, fs, path::Path};

const ALLOWED_SYSCTL_KEYS: &[&str] = &[
    "vm.swappiness",
    "net.core.somaxconn",
    "net.ipv4.tcp_tw_reuse",
    "net.ipv4.tcp_max_syn_backlog",
    "net.ipv4.ip_forward",
    "fs.file-max",
];

const MANAGED: &str = "# Managed by Armilore";
const FORWARD: &str = "net.ipv4.ip_forward";

fn read_value(key: &str) -> Result<String> {
    let path = format!("/proc/sys/{}", key.replace('.', "/"));
    Ok(crate::ops::reader::text(path)?.trim().to_owned())
}

pub(crate) fn current() -> BTreeMap<String, String> {
    ALLOWED_SYSCTL_KEYS
        .iter()
        .filter_map(|&k| read_value(k).ok().map(|v| (k.to_owned(), v)))
        .collect()
}

// Replace only submitted keys. Other managed entries survive a partial update.
fn render(path: &Path, edits: &BTreeMap<String, String>) -> Result<String> {
    let mut lines = vec![MANAGED.to_owned()];
    if path.try_exists()? {
        let existing = crate::ops::reader::text(path)?;
        let mut original = existing.lines();
        ensure!(
            original.next() == Some(MANAGED),
            "unmanaged sysctl file: {}",
            path.display()
        );
        for line in original {
            if let Some((key, _)) = line.split_once('=')
                && edits.contains_key(key.trim())
            {
                continue;
            }
            lines.push(line.to_owned());
        }
    }
    lines.extend(edits.iter().map(|(key, val)| format!("{key} = {val}")));
    Ok(lines.join("\n") + "\n")
}

async fn apply_kernel(state: &AppState, edits: &BTreeMap<String, String>) -> Result<()> {
    if edits.is_empty() {
        return Ok(());
    }
    let mut changes = Vec::new();
    for (k, v) in edits {
        ensure!(
            ALLOWED_SYSCTL_KEYS.contains(&k.as_str()),
            "disallowed sysctl key: {k}"
        );
        ensure!(
            !v.is_empty() && v.len() <= 20 && v.bytes().all(|b| b.is_ascii_digit()),
            "invalid numeric sysctl value for {k}"
        );
        let value = v.parse::<u64>()?;
        ensure!(
            v == "0" || !v.starts_with('0'),
            "expected a decimal value for {k}"
        );
        match k.as_str() {
            FORWARD => ensure!(value <= 1, "IPv4 forwarding accepts 0 or 1"),
            "net.ipv4.tcp_tw_reuse" => ensure!(value <= 2, "TCP reuse accepts 0, 1 or 2"),
            "vm.swappiness" => ensure!(value <= 200, "swappiness must be between 0 and 200"),
            _ => ensure!(value > 0, "expected a positive value for {k}"),
        }
        let old = read_value(k)?;
        if &old != v {
            changes.push((k, old, v));
        }
    }
    let disabling = edits.get(FORWARD).is_some_and(|v| v == "0");
    if disabling {
        ensure!(
            !state.db.with_conn(|c| Ok(c.query_row(
                "SELECT EXISTS(SELECT 1 FROM firewall_forwards WHERE marker<>'')",
                [],
                |r| r.get::<_, bool>(0)
            )?))?,
            "remove managed forwarding rules before disabling IPv4 forwarding"
        );
    }
    let conf = Path::new("/etc/sysctl.d/99-armilore.conf");
    let forwarding = Path::new("/etc/sysctl.d/99-armilore_forward.conf");
    let mut backup = FileBackup::capture_optional(&[conf])?;
    let config = render(conf, edits)?;
    let remove_forward = disabling
        && forwarding.try_exists()?
        && forwarding.symlink_metadata()?.is_file()
        && crate::ops::reader::text(forwarding)?
            .starts_with("# Managed by Armilore NAT forwarding\n");
    let mut applied = 0;
    let result: Result<()> = async {
        for (index, (key, _, val)) in changes.iter().enumerate() {
            applied = index + 1;
            set_sysctl(key, val).await?;
        }
        backup.apply_writes(&[(conf, config.as_bytes())])?;
        if remove_forward {
            fs::remove_file(forwarding)?;
        }
        Ok(())
    }
    .await;
    if let Err(err) = result {
        let mut failed = Vec::new();
        if let Err(e) = backup.rollback() {
            failed.push(e.to_string());
        }
        for (key, old, _) in changes[..applied].iter().rev() {
            if let Err(e) = set_sysctl(key, old).await {
                failed.push(e.to_string());
            }
        }
        if !failed.is_empty() {
            bail!("{err}; rollback: {}", failed.join(", "));
        }
        return Err(err);
    }
    Ok(())
}

pub(crate) fn hostname() -> Result<String> {
    Ok(crate::ops::reader::text("/proc/sys/kernel/hostname")?
        .trim()
        .to_owned())
}

pub(crate) async fn apply(
    state: &AppState,
    name: Option<&str>,
    zone: Option<&str>,
    edits: &BTreeMap<String, String>,
) -> Result<()> {
    let name = name.map(str::trim).filter(|s| !s.is_empty());
    let zone = zone.map(str::trim).filter(|s| !s.is_empty());
    ensure!(
        name.is_some() || zone.is_some() || !edits.is_empty(),
        "no settings supplied"
    );
    if let Some(host) = name {
        ensure!(
            host.len() <= 63
                && host.split('.').all(|s| !s.is_empty()
                    && !s.starts_with('-')
                    && !s.ends_with('-')
                    && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')),
            "invalid hostname"
        );
    }
    if let Some(tz) = zone {
        ensure!(
            timezone::resolve(tz).is_some() && Path::new("/usr/share/zoneinfo").join(tz).is_file(),
            "invalid host timezone"
        );
    }
    let old_host = name.map(|_| hostname()).transpose()?;
    let old_zone = zone.map(|_| timezone::current());
    let mut changed_host = false;
    let mut changed_zone = false;
    let result: Result<()> = async {
        if let Some(host) = name
            && Some(host) != old_host.as_deref()
        {
            checked_host("hostnamectl", &["set-hostname", host]).await?;
            changed_host = true;
        }
        if let Some(tz) = zone
            && Some(tz) != old_zone.as_deref()
        {
            checked_host("timedatectl", &["set-timezone", tz]).await?;
            changed_zone = true;
        }
        apply_kernel(state, edits).await
    }
    .await;
    if let Err(err) = result {
        let mut failed = Vec::new();
        if changed_zone && let Some(old) = old_zone {
            if timezone::resolve(&old).is_none() {
                failed.push("original time zone unavailable".to_owned());
            } else if let Err(e) = checked_host("timedatectl", &["set-timezone", &old]).await {
                failed.push(e.to_string());
            }
        }
        if changed_host
            && let Some(old) = old_host
            && let Err(e) = checked_host("hostnamectl", &["set-hostname", "--", &old]).await
        {
            failed.push(e.to_string());
        }
        if !failed.is_empty() {
            bail!("{err}; rollback: {}", failed.join(", "));
        }
        return Err(err);
    }
    Ok(())
}
