//! Host firewall management: live detection (`ufw`, `firewall-cmd`, `iptables`, `ip6tables`,
//! `nft`), persisted panel-managed rules (`firewall_rules`), enable/disable toggle, and
//! validated rule CRUD routed through [`crate::ops::run_audited`].

pub mod advanced;
pub(crate) mod agent;
mod backend;
mod policy;
pub(crate) mod safety;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use anyhow::{Result, bail, ensure};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use backend::Host;
use jiff::Timestamp;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::net::IpAddr;
use std::str::FromStr;
use std::time::Duration;
use tokio::process::Command;

/// Bytes of raw tool output kept in a diagnostic report.
const MAX_REPORT_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManagedFirewallRule {
    pub id: i64,
    pub port: String,
    pub protocol: String,
    pub action: String,
    pub source: String,
    pub comment: String,
    pub created_at: i64,
    pub backend: String,
    pub zone: String,
    pub marker: String,
    #[serde(default)]
    pub verified: bool,
    #[serde(default)]
    pub restorable: bool,
    #[serde(default)]
    pub forgettable: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateFirewallRuleRequest {
    pub port: String,
    #[serde(default = "default_protocol")]
    pub protocol: String,
    #[serde(default = "default_action")]
    pub action: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub comment: String,
}

#[derive(Debug, Deserialize)]
pub struct ToggleFirewallRequest {
    pub backend: String,
    pub enabled: bool,
}

fn default_protocol() -> String {
    "tcp".to_string()
}

fn default_action() -> String {
    "allow".to_string()
}

pub fn validate_port(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    ensure!(!trimmed.is_empty(), "port is required");
    if let Some((a, b)) = trimmed.split_once(':').or_else(|| trimmed.split_once('-')) {
        let start: u16 = a
            .trim()
            .parse()
            .map_err(|_| anyhow::anyhow!("invalid port range start"))?;
        let end: u16 = b
            .trim()
            .parse()
            .map_err(|_| anyhow::anyhow!("invalid port range end"))?;
        ensure!(
            start >= 1 && end > start,
            "port range must satisfy 1 <= start < end <= 65535"
        );
        return Ok(format!("{start}:{end}"));
    }
    let port: u16 = trimmed
        .parse()
        .map_err(|_| anyhow::anyhow!("port must be between 1 and 65535"))?;
    ensure!(port >= 1, "port must be between 1 and 65535");
    Ok(port.to_string())
}

pub fn validate_protocol(raw: &str) -> Result<String> {
    let proto = raw.trim().to_ascii_lowercase();
    match proto.as_str() {
        "tcp" | "udp" | "any" => Ok(proto),
        "" => Ok("tcp".to_string()),
        _ => bail!("protocol must be tcp, udp, or any"),
    }
}

pub fn validate_action(raw: &str) -> Result<String> {
    let action = raw.trim().to_ascii_lowercase();
    match action.as_str() {
        "allow" | "accept" => Ok("allow".to_string()),
        "deny" | "drop" | "reject" => Ok("deny".to_string()),
        _ => bail!("action must be allow or deny"),
    }
}

pub fn validate_source(raw: &str) -> Result<String> {
    let src = raw.trim();
    if src.is_empty() || src.eq_ignore_ascii_case("any") || src == "*" || src == "0.0.0.0/0" {
        return Ok("0.0.0.0/0".to_string());
    }
    if let Some((ip_part, prefix_part)) = src.split_once('/') {
        let addr =
            IpAddr::from_str(ip_part.trim()).map_err(|_| anyhow::anyhow!("invalid CIDR IP"))?;
        let prefix: u8 = prefix_part
            .trim()
            .parse()
            .map_err(|_| anyhow::anyhow!("invalid CIDR prefix"))?;
        let max_prefix = match addr {
            IpAddr::V4(_) => 32,
            IpAddr::V6(_) => 128,
        };
        ensure!(prefix <= max_prefix, "CIDR prefix out of range");
        // Match the network printed by iptables -S, including host bits in user input.
        let network = match addr {
            IpAddr::V4(ip) => IpAddr::V4(
                (u32::from(ip) & u32::MAX.checked_shl(32 - u32::from(prefix)).unwrap_or(0)).into(),
            ),
            IpAddr::V6(ip) => IpAddr::V6(
                (u128::from(ip) & u128::MAX.checked_shl(128 - u32::from(prefix)).unwrap_or(0))
                    .into(),
            ),
        };
        return Ok(format!("{network}/{prefix}"));
    }
    let addr = IpAddr::from_str(src).map_err(|_| anyhow::anyhow!("invalid source IP or CIDR"))?;
    Ok(addr.to_string())
}

pub fn validate_comment(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    ensure!(trimmed.len() <= 120, "comment is too long (max 120 chars)");
    ensure!(
        !trimmed.chars().any(char::is_control),
        "comment contains invalid control characters"
    );
    Ok(trimmed.to_string())
}

pub fn list_managed_rules(state: &AppState) -> Result<Vec<ManagedFirewallRule>> {
    state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, port, protocol, action, source, comment, created_at,backend,zone,marker
             FROM firewall_rules ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ManagedFirewallRule {
                id: r.get(0)?,
                port: r.get(1)?,
                protocol: r.get(2)?,
                action: r.get(3)?,
                source: r.get(4)?,
                comment: r.get(5)?,
                created_at: r.get(6)?,
                backend: r.get(7)?,
                zone: r.get(8)?,
                marker: r.get(9)?,
                verified: false,
                restorable: false,
                forgettable: false,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
}

async fn run_cmd(binary: &str, args: &[String]) -> Result<(bool, String)> {
    let (status, text) = command_status(binary, args).await?;
    Ok((status.success(), text))
}

async fn command_status(
    binary: &str,
    args: &[String],
) -> Result<(std::process::ExitStatus, String)> {
    let mut cmd = Command::new(binary);
    cmd.args(args).kill_on_drop(true).env("LC_ALL", "C");
    let out = tokio::time::timeout(Duration::from_secs(5), cmd.output())
        .await
        .map_err(|_| anyhow::anyhow!("{binary} timed out"))?
        .map_err(|err| anyhow::anyhow!("failed to run {binary}: {err}"))?;
    let mut text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if !err.is_empty() {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&err);
    }
    Ok((out.status, text))
}

async fn apply_host_toggle(enabled: bool, manager: &str) -> Result<()> {
    let (ok, out) = match manager {
        "ufw" => {
            run_cmd(
                "ufw",
                &[
                    "--force".into(),
                    if enabled {
                        "enable".into()
                    } else {
                        "disable".into()
                    },
                ],
            )
            .await?
        }
        "firewalld" => {
            run_cmd(
                "systemctl",
                &[
                    if enabled {
                        "start".into()
                    } else {
                        "stop".into()
                    },
                    "firewalld".into(),
                ],
            )
            .await?
        }
        _ => bail!("this backend does not have a global switch"),
    };
    ensure!(ok, "firewall toggle failed: {out}");
    ensure!(
        host_enabled(manager).await? == enabled,
        "firewall did not reach requested state"
    );
    Ok(())
}

async fn host_enabled(manager: &str) -> Result<bool> {
    let active = match manager {
        "ufw" => {
            let (ok, result) = run_cmd("ufw", &["status".into()]).await?;
            ensure!(ok, "cannot verify UFW status");
            match result.lines().next() {
                Some("Status: active") => true,
                Some("Status: inactive") => false,
                _ => bail!("unknown UFW status"),
            }
        }
        "firewalld" => {
            let (_, result) =
                run_cmd("systemctl", &["is-active".into(), "firewalld".into()]).await?;
            ensure!(
                matches!(result.as_str(), "active" | "inactive"),
                "cannot verify firewalld status"
            );
            result == "active"
        }
        _ => bail!("unsupported firewall manager"),
    };
    Ok(active)
}

fn build_ufw_rule_args(
    delete: bool,
    port: &str,
    protocol: &str,
    action: &str,
    source: &str,
    comment: &str,
) -> Vec<String> {
    let mut args = Vec::new();
    if delete {
        args.push("--force".to_string());
        args.push("delete".to_string());
    }
    args.push(action.to_string());
    if source == "0.0.0.0/0" {
        if protocol == "any" {
            args.push(port.to_string());
        } else {
            args.push(format!("{port}/{protocol}"));
        }
    } else {
        args.push("from".to_string());
        args.push(source.to_string());
        args.push("to".to_string());
        args.push("any".to_string());
        args.push("port".to_string());
        args.push(port.to_string());
        if protocol != "any" {
            args.push("proto".to_string());
            args.push(protocol.to_string());
        }
    }
    if !delete && !comment.is_empty() {
        args.push("comment".to_string());
        args.push(comment.to_string());
    }
    args
}

/// Shared by the panel and MCP. Development hosts are read-only.
pub async fn collect_firewall_status(state: &AppState) -> Result<Value> {
    let mut managed_rules = list_managed_rules(state)?;
    if !state.full_host_access {
        return Ok(
            json!({"backend":"unavailable","enabled":false,"editable":false,"toggleable":false,
            "simulated":false,"managed_rules":managed_rules,"rules":[],"reports":[]}),
        );
    }
    let host = Host::detect().await;
    backend::refresh(&host, &mut managed_rules).await;
    let mut reports = Vec::new();
    let mut rules = Vec::new();

    for (binary, args) in [
        ("ufw", &["status", "numbered"][..]),
        ("firewall-cmd", &["--list-all-zones"][..]),
        ("iptables", &["-w", "2", "-S"][..]),
        ("ip6tables", &["-w", "2", "-S"][..]),
        ("nft", &["list", "ruleset"][..]),
    ] {
        let mut cmd = Command::new(binary);
        cmd.args(args).kill_on_drop(true).env("LC_ALL", "C");
        let result = tokio::time::timeout(Duration::from_secs(3), cmd.output()).await;
        let out = match result {
            Ok(Ok(out)) if out.status.success() => out,
            Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => continue,
            _ => {
                reports.push(json!({ "tool": binary, "error": true, "text": "" }));
                continue;
            }
        };
        let text = String::from_utf8_lossy(&out.stdout[..out.stdout.len().min(MAX_REPORT_BYTES)]);
        if binary == "iptables" || binary == "ip6tables" {
            for line in text
                .lines()
                .filter(|l| l.starts_with("-A INPUT "))
                .take(500)
            {
                let tokens: Vec<_> = line.split_whitespace().collect();
                let value = |key: &str| tokens.windows(2).find(|pair| pair[0] == key).map(|p| p[1]);
                let port = value("--dport")
                    .or_else(|| value("--dports"))
                    .unwrap_or("*");
                let protocol = value("-p").unwrap_or("*");
                rules.push(json!({
                    "port": format!("{port}/{protocol}"),
                    "action": value("-j").unwrap_or("—"),
                    "source": value("-s").unwrap_or("*"),
                    "comment": binary
                }));
            }
        }
        reports.push(json!({
            "tool": binary,
            "text": text,
            "error": false,
            "truncated": out.stdout.len() > MAX_REPORT_BYTES
        }));
    }

    Ok(json!({
        "backend": host.manager,
        "enabled":host.switch_enabled(),
        "toggleable":host.toggle,
        "can_forget":true,
        "editable":matches!(host.manager,"ufw"|"firewalld"|"iptables"),
        "simulated": false,
        "managed_rules": managed_rules,
        "rules": rules,
        "reports": reports
    }))
}

fn check_management_access(
    state: &AppState,
    port: &str,
    protocol: &str,
    action: &str,
    source: &str,
    ip: &str,
) -> Result<()> {
    let same_network = source.split_once('/').is_some_and(|(network, prefix)| {
        let Ok(bits) = prefix.parse::<u32>() else {
            return false;
        };
        match (network.parse::<IpAddr>(), ip.parse::<IpAddr>()) {
            (Ok(IpAddr::V4(net)), Ok(IpAddr::V4(peer))) => {
                (u32::from(net) ^ u32::from(peer)).leading_zeros() >= bits
            }
            (Ok(IpAddr::V6(net)), Ok(IpAddr::V6(peer))) => {
                (u128::from(net) ^ u128::from(peer)).leading_zeros() >= bits
            }
            _ => false,
        }
    });
    if action == "deny"
        && protocol != "udp"
        && (same_network || source.ends_with("/0") || source == ip)
    {
        let (low, high) = port.split_once(':').unwrap_or((port, port));
        let range = low.parse::<u16>()?..=high.parse::<u16>()?;
        let panel_port = state
            .config
            .read()
            .map_err(|_| anyhow::anyhow!("configuration unavailable"))?
            .listen
            .parse::<std::net::SocketAddr>()?
            .port();
        ensure!(
            !range.contains(&panel_port) && !range.contains(&22),
            "refusing to block the panel or SSH management port"
        );
    }
    Ok(())
}

/// Shared rule creation helper used by both `POST /firewall/rules` and MCP `armilore.firewall.rule.add`.
pub async fn create_rule_inner(
    state: &AppState,
    req: CreateFirewallRuleRequest,
    actor: &str,
    ip: &str,
) -> Result<ManagedFirewallRule> {
    ensure!(
        state.full_host_access,
        "host firewall management requires Linux host access"
    );
    let port = validate_port(&req.port)?;
    let protocol = validate_protocol(&req.protocol)?;
    let action = validate_action(&req.action)?;
    let source = validate_source(&req.source)?;
    let comment = validate_comment(&req.comment)?;
    check_management_access(state, &port, &protocol, &action, &source, ip)?;
    let target = format!("{action} {port}/{protocol} from {source}");

    crate::ops::run_audited(
        &state.db,
        "firewall",
        "firewall",
        "create_rule",
        &target,
        actor,
        ip,
        || async {
            safety::ensure_idle(state)?;
            let duplicate: bool = state.db.with_conn(|c| {
                Ok(c.query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM firewall_rules
                        WHERE port = ?1 AND protocol = ?2 AND action = ?3 AND source = ?4
                    )",
                    params![port, protocol, action, source],
                    |r| r.get(0),
                )?)
            })?;
            ensure!(!duplicate, "identical firewall rule already exists");

            let host = Host::detect().await;
            ensure!(
                matches!(host.manager, "ufw" | "iptables" | "firewalld"),
                "no editable firewall manager"
            );
            let zone = if host.manager == "firewalld" {
                backend::default_zone().await?
            } else {
                String::new()
            };
            let rule = ManagedFirewallRule {
                id: 0,
                port,
                protocol,
                action,
                source,
                comment,
                created_at: Timestamp::now().as_second(),
                marker: format!("armilore-{}", uuid::Uuid::new_v4().simple()),
                backend: host.manager.into(),
                zone,
                verified: false,
                restorable: false,
                forgettable: false,
            };
            install_rule(state, &host, rule).await
        },
    )
    .await
}

async fn install_rule(
    state: &AppState,
    host: &Host,
    mut rule: ManagedFirewallRule,
) -> Result<ManagedFirewallRule> {
    backend::change(host, &rule, false).await?;
    let insert=state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO firewall_rules (port,protocol,action,source,comment,created_at,backend,marker,zone)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![rule.port,rule.protocol,rule.action,rule.source,rule.comment,
                rule.created_at,rule.backend,rule.marker,rule.zone])?;
        Ok(c.last_insert_rowid())
    });
    match insert {
        Ok(id) => {
            rule.id = id;
            rule.verified = true;
            Ok(rule)
        }
        Err(e) => {
            backend::change(host, &rule, true)
                .await
                .map_err(|rb| anyhow::anyhow!("{e}; rollback: {rb}"))?;
            Err(e)
        }
    }
}

pub async fn firewall_status(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let data = collect_firewall_status(&state).await?;
    ok_value(data)
}

pub async fn toggle_firewall(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<ToggleFirewallRequest>,
) -> ApiResult {
    let target = if req.enabled { "enable" } else { "disable" };
    let ip = client_ip(&headers);
    let pending = crate::ops::run_audited(
        &state.db,
        "firewall",
        "firewall",
        "toggle",
        target,
        &user.username,
        &ip,
        || async {
            ensure!(
                state.full_host_access,
                "host firewall management requires Linux host access"
            );
            safety::begin(&state, &req).await
        },
    )
    .await
    .map_err(|err| ApiError::bad_request(err.to_string()))?;

    ok_value(json!({ "pending": pending }))
}

pub async fn create_rule(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateFirewallRuleRequest>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let created = create_rule_inner(&state, req, &user.username, &ip)
        .await
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    ok_value(json!(created))
}

/// A reboot may have removed a raw INPUT rule. Reapply only on explicit request.
pub async fn restore_rule(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let ip = client_ip(&headers);
    crate::ops::run_audited(
        &state.db,
        "firewall",
        "firewall",
        "restore_rule",
        &id.to_string(),
        &user.username,
        &ip,
        || async {
            safety::ensure_idle(&state)?;
            ensure!(state.full_host_access, "Linux host access required");
            let rule = list_managed_rules(&state)?
                .into_iter()
                .find(|r| r.id == id)
                .ok_or_else(|| anyhow::anyhow!("missing firewall rule"))?;
            let host = Host::detect().await;
            let mut patch = rule.clone();
            let missing = host
                .missing_protocols(&rule)
                .ok_or_else(|| anyhow::anyhow!("rule backend changed or rule was modified"))?;
            patch.protocol = match missing.as_slice() {
                [] => bail!("rule already present"),
                [only] => (*only).to_owned(),
                _ => "any".to_owned(),
            };
            validate_port(&rule.port)?;
            validate_protocol(&rule.protocol)?;
            validate_source(&rule.source)?;
            validate_action(&rule.action)?;
            check_management_access(
                &state,
                &rule.port,
                &patch.protocol,
                &rule.action,
                &rule.source,
                &ip,
            )?;
            backend::change(&host, &patch, false).await
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({"restored":id}))
}

/// Forget an obsolete record without applying a deletion to an unknown host backend.
pub async fn forget_rule(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let ip = client_ip(&headers);
    crate::ops::run_audited(
        &state.db,
        "firewall",
        "firewall",
        "forget",
        &id.to_string(),
        &user.username,
        &ip,
        || async {
            safety::ensure_idle(&state)?;
            let mut rules = list_managed_rules(&state)?;
            let rule = rules
                .iter_mut()
                .find(|r| r.id == id)
                .ok_or_else(|| anyhow::anyhow!("no such firewall record"))?;
            ensure!(
                state.full_host_access,
                "firewall records require production host access"
            );
            let host = Host::detect().await;
            backend::refresh(&host, std::slice::from_mut(rule)).await;
            ensure!(
                rule.forgettable,
                "cannot verify that the rule is absent from this host"
            );
            backend::verify_absent(rule).await?;
            state.db.with_conn(|c| {
                let n = c.execute(
                    "DELETE FROM firewall_rules WHERE id=?1 AND marker=?2",
                    params![id, rule.marker],
                )?;
                ensure!(n == 1, "firewall record changed");
                Ok(())
            })
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({"removed_record":id}))
}

pub async fn delete_rule(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    if !state.full_host_access {
        return Err(ApiError::forbidden(
            "host firewall management requires Linux host access",
        ));
    }
    let rule = list_managed_rules(&state)?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| ApiError::not_found("firewall rule not found"))?;
    let target = format!(
        "{} {}/{} from {}",
        rule.action, rule.port, rule.protocol, rule.source
    );
    let ip = client_ip(&headers);
    crate::ops::run_audited(
        &state.db,
        "firewall",
        "firewall",
        "delete_rule",
        &target,
        &user.username,
        &ip,
        || async {
            safety::ensure_idle(&state)?;
            let host = Host::detect().await;
            ensure!(
                host.owns(&rule),
                "rule backend changed or ownership cannot be verified"
            );
            if host.manager == "iptables" {
                ensure!(
                    host.missing_protocols(&rule).is_some_and(|p| p.is_empty()),
                    "rule changed; refresh before deletion"
                );
            }
            if rule.action == "allow" && host.enabled {
                check_management_access(
                    &state,
                    &rule.port,
                    &rule.protocol,
                    "deny",
                    &rule.source,
                    &ip,
                )?;
            }
            backend::change(&host, &rule, true).await?;
            let deleted = state.db.with_conn(|c| {
                let n = c.execute(
                    "DELETE FROM firewall_rules WHERE id=?1 AND marker=?2",
                    params![id, rule.marker],
                )?;
                ensure!(n == 1, "rule changed before deletion");
                Ok(())
            });
            if let Err(e) = deleted {
                backend::change(&host, &rule, false)
                    .await
                    .map_err(|rb| anyhow::anyhow!("{e}; rollback: {rb}"))?;
                return Err(e);
            }
            Ok(())
        },
    )
    .await
    .map_err(|err| ApiError::bad_request(err.to_string()))?;

    ok_value(json!({ "deleted": id }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_firewall_ports_sources_and_actions() {
        assert_eq!(validate_port("443").unwrap(), "443");
        assert_eq!(validate_port("8000-8080").unwrap(), "8000:8080");
        assert_eq!(validate_port("8000:8080").unwrap(), "8000:8080");
        assert!(validate_port("0").is_err());
        assert!(validate_port("70000").is_err());
        assert!(validate_port("9000:8000").is_err());
        assert!(validate_port("80; rm -rf /").is_err());

        assert_eq!(validate_protocol("TCP").unwrap(), "tcp");
        assert_eq!(validate_protocol("udp").unwrap(), "udp");
        assert_eq!(validate_protocol("any").unwrap(), "any");
        assert!(validate_protocol("icmp").is_err());

        assert_eq!(validate_action("ALLOW").unwrap(), "allow");
        assert_eq!(validate_action("drop").unwrap(), "deny");
        assert!(validate_action("masquerade").is_err());

        assert_eq!(validate_source("").unwrap(), "0.0.0.0/0");
        assert_eq!(validate_source("any").unwrap(), "0.0.0.0/0");
        assert_eq!(validate_source("192.168.1.10").unwrap(), "192.168.1.10");
        assert_eq!(validate_source("10.0.0.0/8").unwrap(), "10.0.0.0/8");
        assert!(validate_source("10.0.0.0/99").is_err());
        assert!(validate_source("1.2.3.4; evil").is_err());
    }

    #[test]
    fn builds_safe_ufw_arguments() {
        assert_eq!(
            build_ufw_rule_args(false, "443", "tcp", "allow", "0.0.0.0/0", "HTTPS"),
            vec!["allow", "443/tcp", "comment", "HTTPS"]
        );
        assert_eq!(
            build_ufw_rule_args(true, "3306", "tcp", "deny", "10.0.0.0/8", ""),
            vec![
                "--force",
                "delete",
                "deny",
                "from",
                "10.0.0.0/8",
                "to",
                "any",
                "port",
                "3306",
                "proto",
                "tcp"
            ]
        );
    }
}
