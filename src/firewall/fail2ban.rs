//! Fail2ban status, jail configuration and audited actions.
use super::{Operator, check_management_access};
use crate::host::run_host_timeout;
use anyhow::{Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::net::IpAddr;
use std::path::Path as FsPath;
use std::str::FromStr;

const JAIL_CONFIG: &str = "/etc/fail2ban/jail.d/armilore-sshd.local";

fn valid_jail(jail: &str) -> bool {
    jail.starts_with(|c: char| c.is_ascii_alphanumeric())
        && jail
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

async fn service_active() -> Result<bool> {
    let (ok, output) = run_host_timeout("systemctl", &["is-active", "fail2ban"], 5).await?;
    if ok {
        return Ok(true);
    }
    ensure!(
        matches!(output.as_str(), "inactive" | "failed"),
        "cannot check Fail2ban status: {output}"
    );
    Ok(false)
}

async fn banned_addresses(jail: &str) -> Result<Vec<String>> {
    let (ok, output) = run_host_timeout("fail2ban-client", &["status", jail], 8).await?;
    ensure!(ok, "cannot read jail {jail}: {output}");
    let (_, ips) = output
        .lines()
        .find_map(|line| line.split_once("Banned IP list:"))
        .ok_or_else(|| anyhow::anyhow!("missing banned address list for {jail}"))?;
    Ok(ips.split_whitespace().map(String::from).collect())
}

pub(crate) async fn fail2ban_status(requested: Option<&str>) -> Result<Value> {
    let installed = FsPath::new("/usr/bin/fail2ban-client").is_file()
        || FsPath::new("/usr/local/bin/fail2ban-client").is_file();
    let mut jails = Vec::new();
    let mut running = false;
    if installed {
        let (ok, status) = run_host_timeout("fail2ban-client", &["status"], 8).await?;
        running = ok;
        if ok {
            let (_, list) = status
                .lines()
                .find_map(|line| line.split_once("Jail list:"))
                .ok_or_else(|| anyhow::anyhow!("missing Fail2ban jail list"))?;
            jails = list
                .split(',')
                .map(str::trim)
                .filter(|j| valid_jail(j))
                .map(String::from)
                .collect();
        } else {
            ensure!(
                !service_active().await?,
                "cannot read active Fail2ban service: {status}"
            );
        }
    }
    // Never substitute another jail when the operator explicitly selected one.
    let jail = match requested {
        Some(name) => jails.iter().find(|j| j.as_str() == name),
        None => jails
            .iter()
            .find(|j| j.as_str() == "sshd")
            .or_else(|| jails.first()),
    };
    let (banned, jail_error) = match jail {
        Some(name) => match banned_addresses(name).await {
            Ok(addresses) => (addresses, None),
            Err(err) => (Vec::new(), Some(err.to_string())),
        },
        None => (Vec::new(), None),
    };
    let (maxretry, bantime, findtime) = if installed {
        read_fail2ban_jail_settings()
    } else {
        (default_maxretry(), default_bantime(), default_findtime())
    };
    let mut status = json!({
        "installed": installed, "running": running, "jails": jails, "jail": jail,
        "banned": banned, "jail_error": jail_error,
        "maxretry": maxretry, "bantime": bantime, "findtime": findtime
    });
    if installed {
        let raw = crate::host::read_config(FsPath::new(JAIL_CONFIG)).unwrap_or_default();
        let mut settings = serde_json::Map::new();
        for line in raw.lines() {
            if let Some((key, value)) = line.split_once('=')
                && matches!(
                    key.trim(),
                    "port" | "logpath" | "banaction" | "mode" | "ignoreip"
                )
            {
                settings.insert(key.trim().to_owned(), json!(value.trim()));
            }
        }
        status["settings"] = Value::Object(settings);
        status["revision"] = json!(crate::auth::sha256_hex(&raw));
    }
    if requested.is_none() {
        status["sshd_banned"] = if jail.is_some_and(|j| j == "sshd") {
            json!(banned)
        } else {
            json!([])
        };
    }
    Ok(status)
}

fn parse_fail2ban_jail_ini(raw: &str) -> (u32, u32, u32) {
    let mut maxretry = default_maxretry();
    let mut bantime = default_bantime();
    let mut findtime = default_findtime();
    let mut section = "default".to_string();
    let mut jail = Vec::new();
    let mut defaults = Vec::new();
    for line in raw.lines() {
        let line = line.split(['#', ';']).next().unwrap_or_default().trim();
        if line.starts_with('[') {
            section = line.trim_matches(['[', ']']).to_lowercase();
        } else if section == "sshd" {
            jail.push(line);
        } else if section == "default" {
            defaults.push(line);
        }
    }
    for trimmed in defaults.into_iter().chain(jail) {
        if let Some((k, v)) = trimmed.split_once('=') {
            let val = v.trim();
            match k.trim().to_ascii_lowercase().as_str() {
                "maxretry" => {
                    if let Ok(n) = val.parse::<u32>() {
                        maxretry = n;
                    }
                }
                "bantime" => {
                    if let Ok(n) = val.parse::<u32>() {
                        bantime = n;
                    }
                }
                "findtime" => {
                    if let Ok(n) = val.parse::<u32>() {
                        findtime = n;
                    }
                }
                _ => {}
            }
        }
    }
    (maxretry, bantime, findtime)
}

fn read_fail2ban_jail_settings() -> (u32, u32, u32) {
    for path in [JAIL_CONFIG, "/etc/fail2ban/jail.local"] {
        if let Ok(raw) = crate::host::read_config(FsPath::new(path))
            && !raw.is_empty()
        {
            return parse_fail2ban_jail_ini(&raw);
        }
    }
    (default_maxretry(), default_bantime(), default_findtime())
}

#[derive(Deserialize)]
pub(crate) struct Fail2banActionRequest {
    settings: Option<std::collections::BTreeMap<String, String>>,
    revision: Option<String>,
    action: String,
    #[serde(default)]
    ip: String,
    #[serde(default = "default_sshd")]
    jail: String,
    #[serde(default = "default_maxretry")]
    maxretry: u32,
    #[serde(default = "default_bantime")]
    bantime: u32,
    #[serde(default = "default_findtime")]
    findtime: u32,
}

fn default_sshd() -> String {
    "sshd".into()
}
fn default_maxretry() -> u32 {
    5
}
fn default_bantime() -> u32 {
    3600
}
fn default_findtime() -> u32 {
    600
}

impl Operator {
    pub(crate) async fn fail2ban_operate(self, mut req: Fail2banActionRequest) -> Result<()> {
        let jail = req.jail.trim();
        ensure!(valid_jail(jail), "invalid fail2ban jail name");

        let act = req.action.trim().to_ascii_lowercase();
        let target = if matches!(act.as_str(), "ban" | "unban") {
            req.ip = IpAddr::from_str(req.ip.trim())
                .map_err(|_| anyhow::anyhow!("valid IP required"))?
                .to_string();
            format!("fail2ban:{jail}:{}", req.ip)
        } else {
            format!("fail2ban:{jail}")
        };
        self.apply(&act, &target, async {
            match act.as_str() {
                "start" | "stop" | "restart" => {
                    let (ok, out) = run_host_timeout("systemctl", &[&act, "fail2ban"], 8).await?;
                    ensure!(ok, "systemctl {act} fail2ban failed: {out}");
                    Ok(())
                }
                "ban" | "unban" => {
                    if act == "ban" {
                        check_management_access(
                            &self.state,
                            "1:65535",
                            "tcp",
                            "deny",
                            &req.ip,
                            &self.ip,
                        )
                        .await?;
                    }
                    let sub = if act == "ban" { "banip" } else { "unbanip" };
                    let (ok, out) =
                        run_host_timeout("fail2ban-client", &["set", jail, sub, &req.ip], 8)
                            .await?;
                    ensure!(ok, "fail2ban-client {sub} failed: {out}");
                    Ok(())
                }

                "save_jail" => {
                    ensure!(jail == "sshd", "only SSH jail thresholds can be edited");
                    save_ssh_jail(&req).await
                }
                other => bail!("unsupported fail2ban action: {other}"),
            }
        })
        .await
    }
}

async fn save_ssh_jail(req: &Fail2banActionRequest) -> Result<()> {
    let (maxretry, bantime, findtime) = (req.maxretry, req.bantime, req.findtime);
    ensure!(
        (2..=50).contains(&maxretry),
        "maxretry must be between 2 and 50"
    );
    ensure!(
        (60..=86400 * 30).contains(&bantime),
        "bantime must be between 60 and 2592000 seconds"
    );
    ensure!(
        (60..=86400).contains(&findtime),
        "findtime must be between 60 and 86400 seconds"
    );
    let running = service_active().await?;
    let mut conf = format!(
        "# Managed by Armilore\n[sshd]\nenabled = true\nmaxretry = {maxretry}\nbantime = {bantime}\nfindtime = {findtime}\n"
    );
    let path = FsPath::new(JAIL_CONFIG);
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p)?;
    }

    let current = crate::host::read_config(path)?;
    if let Some(revision) = &req.revision {
        ensure!(
            crate::auth::sha256_hex(&current) == *revision,
            "jail changed, refresh before saving"
        )
    }
    if let Some(settings) = &req.settings {
        for (key, value) in settings {
            let value = value.trim();
            if value.is_empty() {
                continue;
            }
            ensure!(
                value.len() <= 2048 && !value.chars().any(char::is_control),
                "invalid jail option"
            );
            match key.as_str() {
                "port" => ensure!(
                    value == "ssh"
                        || value
                            .split(',')
                            .all(|n| n.parse::<u16>().is_ok_and(|n| n > 0)),
                    "invalid SSH port"
                ),
                "logpath" => ensure!(
                    value.starts_with("/var/log/")
                        && !value.contains("..")
                        && value
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"/._-*".contains(&b)),
                    "invalid log path"
                ),
                "banaction" => ensure!(
                    matches!(
                        value,
                        "iptables-multiport"
                            | "nftables-multiport"
                            | "nftables"
                            | "firewallcmd-multiport"
                            | "ufw"
                    ),
                    "unsupported jail action"
                ),
                "mode" => ensure!(
                    matches!(value, "normal" | "ddos" | "extra" | "aggressive"),
                    "invalid jail mode"
                ),
                "ignoreip" => {
                    for address in value.split_whitespace() {
                        super::validate_source(address)?;
                        ensure!(!matches!(address, "*" | "any"), "invalid address");
                    }
                }
                _ => bail!("unsupported jail field"),
            }
            conf.push_str(&format!("{key} = {value}\n"));
        }
    } else {
        for line in current.lines() {
            if line.split_once('=').is_some_and(|(key, _)| {
                matches!(
                    key.trim(),
                    "port" | "logpath" | "banaction" | "mode" | "ignoreip"
                )
            }) {
                conf.push_str(line);
                conf.push('\n');
            }
        }
    }
    let mut previous = crate::ops::FileBackup::capture_optional(&[path])?;
    previous.apply_writes(&[(path, conf.as_bytes())])?;
    let apply = |arg: &'static str| async move {
        let (ok, out) = run_host_timeout("fail2ban-client", &[arg], 8).await?;
        ensure!(ok, "fail2ban {arg} failed: {out}");
        Ok::<_, anyhow::Error>(())
    };
    if let Err(error) = apply("-t").await {
        previous
            .rollback()
            .map_err(|rb| anyhow::anyhow!("{error}; rollback failed: {rb}"))?;
        return Err(error);
    }
    if running && let Err(error) = apply("reload").await {
        previous
            .rollback()
            .map_err(|rb| anyhow::anyhow!("{error}; rollback failed: {rb}"))?;
        apply("reload")
            .await
            .map_err(|rb| anyhow::anyhow!("{error}; rollback reload failed: {rb}"))?;
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::parse_fail2ban_jail_ini;

    #[test]
    fn parses_saved_fail2ban_jail_thresholds() {
        let raw = "# Managed by Armilore\n[sshd]\nenabled = true\nmaxretry = 3\nbantime = 86400\nfindtime = 900\n";
        assert_eq!(parse_fail2ban_jail_ini(raw), (3, 86400, 900));
    }
}
