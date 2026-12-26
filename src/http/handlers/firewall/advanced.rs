//! Advanced host firewall & intrusion prevention: NAT port forwarding, IP allow/deny rules,
//! ICMP ping toggle, and Fail2ban SSH jail administration.

use super::backend::{self, Host, Step};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use anyhow::{Result, bail, ensure};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use std::net::IpAddr;
use std::path::Path as FsPath;
use std::str::FromStr;
use std::time::Duration;
use tokio::process::Command;

async fn exec_cmd(bin: &str, args: &[&str]) -> Result<(bool, String)> {
    let out = tokio::time::timeout(
        Duration::from_secs(8),
        Command::new(bin).args(args).kill_on_drop(true).output(),
    )
    .await
    .map_err(|_| anyhow::anyhow!("{bin} timed out"))?
    .map_err(|e| anyhow::anyhow!("{bin}: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Ok((
        out.status.success(),
        if stderr.is_empty() {
            stdout
        } else {
            format!("{stdout}\n{stderr}").trim().to_string()
        },
    ))
}

// ---------------------------------------------------------------------------
// 1. NAT Port Forwarding
// ---------------------------------------------------------------------------

pub async fn list_forwards(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, protocol, src_port, target_ip, target_port, comment, backend, created_at
             FROM firewall_forwards ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "protocol": r.get::<_, String>(1)?,
                "src_port": r.get::<_, i64>(2)?,
                "target_ip": r.get::<_, String>(3)?,
                "target_port": r.get::<_, i64>(4)?,
                "comment": r.get::<_, String>(5)?,
                "backend": r.get::<_, String>(6)?,
                "created_at": r.get::<_, i64>(7)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateForwardRequest {
    #[serde(default = "default_tcp")]
    protocol: String,
    src_port: u16,
    target_ip: String,
    target_port: u16,
    #[serde(default)]
    comment: String,
}

fn default_tcp() -> String {
    "tcp".into()
}

fn iptables_step(table: &str, chain: &str, args: &str, marker: &str) -> Step {
    let cmd = |op: &str| {
        let mut a = vec![
            "-w".into(),
            "2".into(),
            "-t".into(),
            table.to_string(),
            op.to_owned(),
            chain.to_owned(),
        ];
        a.extend([
            "-m".into(),
            "comment".into(),
            "--comment".into(),
            marker.to_owned(),
        ]);
        a.extend(args.split_ascii_whitespace().map(str::to_string));
        a
    };
    Step {
        tool: "iptables",
        add: cmd(if table == "filter" { "-I" } else { "-A" }),
        remove: cmd("-D"),
        check: cmd("-C"),
    }
}

fn zone_rule(zone: &str, kind: &str, value: &str, permanent: bool) -> Step {
    let cmd = |op: &str| {
        let mut args = vec![format!("--zone={zone}")];
        if permanent {
            args.push("--permanent".into());
        }
        args.push(format!("--{op}-{kind}={value}"));
        args
    };
    Step {
        tool: "firewall-cmd",
        add: cmd("add"),
        remove: cmd("remove"),
        check: cmd("query"),
    }
}

fn forward_steps(proto: &str, src: u16, ip: &str, dst: u16, marker: &str, zone: &str) -> Vec<Step> {
    if !zone.is_empty() {
        let spec = format!("port={src}:proto={proto}:toport={dst}:toaddr={ip}");
        return [true, false]
            .into_iter()
            .map(|p| zone_rule(zone, "forward-port", &spec, p))
            .collect();
    }
    // Limit reverse traffic and SNAT to this DNAT flow, including the original
    // destination port. Two mappings to the same upstream are independent.
    let conn = format!("-m conntrack --ctstate DNAT --ctorigdstport {src}");
    let dest = format!("-p {proto} -d {ip} --dport {dst} {conn}");
    vec![
        iptables_step(
            "filter",
            "FORWARD",
            &format!("{dest} --ctdir ORIGINAL -j ACCEPT"),
            marker,
        ),
        iptables_step(
            "filter",
            "FORWARD",
            &format!("-p {proto} -s {ip} --sport {dst} {conn} --ctdir REPLY -j ACCEPT"),
            marker,
        ),
        iptables_step(
            "nat",
            "POSTROUTING",
            &format!("{dest} --ctdir ORIGINAL -j MASQUERADE"),
            marker,
        ),
        iptables_step(
            "nat",
            "PREROUTING",
            &format!(
                "-p {proto} --dport {src} -m addrtype --dst-type LOCAL -j DNAT --to-destination {ip}:{dst}"
            ),
            marker,
        ),
    ]
}

async fn apply_steps<T>(
    steps: &[Step],
    delete: bool,
    commit: impl FnOnce() -> Result<T>,
) -> Result<T> {
    let mut changed: Vec<&Step> = Vec::new();
    let result = async {
        for step in steps {
            let present = step.exists().await?;
            if delete && !present {
                continue;
            }
            ensure!(delete || !present, "a matching rule already exists");
            step.change(delete).await?;
            changed.push(step);
            ensure!(step.exists().await? != delete, "host did not apply rule");
        }
        commit()
    }
    .await;
    if let Err(e) = result {
        let mut incomplete = false;
        for step in changed.into_iter().rev() {
            if step.change(!delete).await.is_err()
                || !matches!(step.exists().await, Ok(v) if v==delete)
            {
                incomplete = true;
            }
        }
        if incomplete {
            bail!("{e}; incomplete rollback, inspect host firewall");
        }
        return Err(e);
    }
    result
}

async fn set_sysctl(key: &str, val: &str) -> Result<()> {
    let (ok, out) = exec_cmd("sysctl", &["-w", &format!("{key}={val}")]).await?;
    ensure!(ok, "sysctl {key} failed: {out}");
    ensure!(
        std::fs::read_to_string(format!("/proc/sys/{}", key.replace('.', "/")))?.trim() == val,
        "sysctl did not apply {key}"
    );
    Ok(())
}

pub async fn create_forward(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateForwardRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
    if !state.full_host_access {
        return Err(ApiError::forbidden("Linux host access required"));
    }
    let proto = req.protocol.trim().to_ascii_lowercase();
    let src = req.src_port;
    let dst = req.target_port;
    let addr = req
        .target_ip
        .trim()
        .parse::<std::net::Ipv4Addr>()
        .map_err(|_| ApiError::bad_request("IPv4 destination required"))?;
    if !matches!(proto.as_str(), "tcp" | "udp")
        || src == 0
        || dst == 0
        || addr.is_unspecified()
        || addr.is_multicast()
        || addr.is_broadcast()
        || addr.is_loopback()
    {
        return Err(ApiError::bad_request("invalid IPv4 forwarding rule"));
    }
    let target = addr.to_string();
    let comment = super::validate_comment(&req.comment)?;
    let ip = client_ip(&headers);
        let id = crate::ops::run_audited(
            &state.db,
            "firewall",
            "firewall",
            "create",
            &format!("nat:{proto}:{src}->{target}:{dst}"),
            &user.username,
            &ip,
            || async {
        super::safety::ensure_idle(&state)?;
        super::check_management_access(&state,&src.to_string(),&proto,"deny","0.0.0.0/0",&ip)?;
        let duplicate = state.db.with_conn(|c|{
            Ok(c.query_row(
                "SELECT EXISTS(SELECT 1 FROM firewall_forwards WHERE protocol=?1 AND src_port=?2)",
                params![proto,src],|r|r.get::<_,bool>(0),
            )?)
        })?;
        ensure!(!duplicate,"source port already forwarded");
        let host=Host::detect().await;
        let zone=match host.manager{
            "firewalld"=>backend::default_zone().await?,
            "iptables" if host.v4=>String::new(),
            _=>bail!("IPv4 forwarding requires firewalld or an independent iptables backend"),
        };
        let marker=format!("armilore-nat-{}",uuid::Uuid::new_v4().simple());
        let steps=forward_steps(&proto,src,&target,dst,&marker,&zone);
        let _sys=crate::ops::lock_resource("system").await;
        let old=std::fs::read_to_string("/proc/sys/net/ipv4/ip_forward")?;
        let conf=FsPath::new("/etc/sysctl.d/99-armilore_forward.conf");
        let mut backup=crate::ops::FileBackup::capture_optional(&[conf])?;
        let apply=async {
            if old.trim()!="1"{set_sysctl("net.ipv4.ip_forward","1").await?;}
            backup.apply_writes(&[(conf,b"# Managed by Armilore NAT forwarding\nnet.ipv4.ip_forward = 1\n")])?;
            apply_steps(&steps,false,||state.db.with_conn(|c|{
                c.execute("INSERT INTO firewall_forwards(protocol,src_port,target_ip,target_port,comment,backend,created_at,marker,zone)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![proto,src,target,dst,comment,host.manager,Timestamp::now().as_second(),marker,zone])?;
                Ok(c.last_insert_rowid())
            })).await
        }.await;
        if let Err(err)=apply {
            let files=backup.rollback();
            let runtime=if old.trim()=="0"{set_sysctl("net.ipv4.ip_forward","0").await}else{Ok(())};
            if files.is_err()||runtime.is_err(){bail!("{err}; failed to restore forwarding settings: {files:?} {runtime:?}");}
            return Err(err);
        }
        apply
            },
        ).await.map_err(|e|ApiError::bad_request(e.to_string()))?;
        ok_value(json!({"id":id}))
    }).await
}

pub async fn delete_forward(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
    if !state.full_host_access {
        return Err(ApiError::forbidden("Linux host access required"));
    }
        crate::ops::run_audited(
            &state.db,
            "firewall",
            "firewall",
            "delete",
            &format!("nat#{id}"),
            &user.username,
            &client_ip(&headers),
            || async {
        super::safety::ensure_idle(&state)?;
        let (proto,src,target,dst,backend,marker,zone) = state.db.with_conn(|c| {
            Ok(c.query_row(
                "SELECT protocol,src_port,target_ip,target_port,backend,marker,zone FROM firewall_forwards WHERE id=?1",
                [id],|r| Ok((r.get::<_,String>(0)?,r.get::<_,u16>(1)?,r.get::<_,String>(2)?,
                    r.get::<_,u16>(3)?,r.get::<_,String>(4)?,r.get::<_,String>(5)?,r.get::<_,String>(6)?)),
            )?)
        })?;
        let host=Host::detect().await;
        ensure!(host.manager==backend && marker.starts_with("armilore-nat-") && ((backend=="iptables" && host.v4 && zone.is_empty()) || (backend=="firewalld" && !zone.is_empty())),
            "legacy or changed firewall rule; cannot verify ownership");
        let mut steps=forward_steps(&proto,src,&target,dst,&marker,&zone);
        steps.reverse();
        apply_steps(&steps,true,||state.db.with_conn(|c|{
            ensure!(c.execute("DELETE FROM firewall_forwards WHERE id=?1 AND marker=?2",params![id,marker])?==1,"forward changed during removal");
            Ok(())
        })).await
            },
        ).await.map_err(|e|ApiError::bad_request(e.to_string()))?;
        ok_value(json!({"deleted":id}))
    }).await
}

// ---------------------------------------------------------------------------
// 2. IP Whitelist / Blacklist Rules
// ---------------------------------------------------------------------------

pub async fn list_ip_rules(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, address, action, comment, backend, created_at
             FROM firewall_ip_rules ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "address": r.get::<_, String>(1)?,
                "action": r.get::<_, String>(2)?,
                "comment": r.get::<_, String>(3)?,
                "backend": r.get::<_, String>(4)?,
                "created_at": r.get::<_, i64>(5)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateIpRuleRequest {
    address: String,
    #[serde(default = "default_deny")]
    action: String,
    #[serde(default)]
    comment: String,
}

fn default_deny() -> String {
    "deny".into()
}

fn ip_steps(host: &Host, addr: &str, action: &str, marker: &str, zone: &str) -> Result<Vec<Step>> {
    let allow = action == "allow";
    let ipv6 = addr.contains(':');
    match host.manager {
        "iptables" => {
            ensure!(
                if ipv6 { host.v6 } else { host.v4 },
                "requested address family is unavailable"
            );
            let jump = if allow { "ACCEPT" } else { "DROP" };
            let mut step =
                iptables_step("filter", "INPUT", &format!("-s {addr} -j {jump}"), marker);
            if ipv6 {
                step.tool = "ip6tables";
            }
            Ok(vec![step])
        }
        "firewalld" => {
            ensure!(!zone.is_empty(), "firewalld zone required");
            let family = if ipv6 { "ipv6" } else { "ipv4" };
            let verdict = if allow { "accept" } else { "drop" };
            let rich = format!("rule family=\"{family}\" source address=\"{addr}\" {verdict}");
            Ok([true, false]
                .into_iter()
                .map(|p| zone_rule(zone, "rich-rule", &rich, p))
                .collect())
        }
        "ufw" => Ok(vec![Step {
            tool: "ufw",
            add: vec![
                action.into(),
                "from".into(),
                addr.into(),
                "comment".into(),
                marker.into(),
            ],
            remove: vec![
                "--force".into(),
                "delete".into(),
                action.into(),
                "from".into(),
                addr.into(),
            ],
            check: vec![action.into(), addr.into(), marker.into()],
        }]),
        _ => bail!("unsupported or ambiguous firewall backend"),
    }
}

pub async fn create_ip_rule(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateIpRuleRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
    if !state.full_host_access {
        return Err(ApiError::forbidden("Linux host access required"));
    }
    let addr = super::validate_source(&req.address)?;
    if addr.ends_with("/0") {
        return Err(ApiError::bad_request("specific IP or CIDR is required"));
    }
    let action = super::validate_action(&req.action)?;
    let comment = super::validate_comment(&req.comment)?;
    let ip = client_ip(&headers);
        let id = crate::ops::run_audited(
            &state.db,
            "firewall",
            "firewall",
            "create",
            &format!("ip:{action}:{addr}"),
            &user.username,
            &ip,
            || async {
        super::safety::ensure_idle(&state)?;
        super::check_management_access(&state,"1:65535","tcp",&action,&addr,&ip)?;
        let exists=state.db.with_conn(|c|Ok(c.query_row(
            "SELECT EXISTS(SELECT 1 FROM firewall_ip_rules WHERE address=?1)",[&addr],|r|r.get::<_,bool>(0))?))?;
        ensure!(!exists,"a rule for this IP already exists");
        let host=Host::detect().await;
        let zone=if host.manager=="firewalld"{backend::default_zone().await?}else{String::new()};
        let marker=format!("armilore-ip-{}",uuid::Uuid::new_v4().simple());
        let steps=ip_steps(&host,&addr,&action,&marker,&zone)?;
        apply_steps(&steps,false,||state.db.with_conn(|c|{
            c.execute("INSERT INTO firewall_ip_rules(address,action,comment,backend,created_at,marker,zone)
                      VALUES(?1,?2,?3,?4,?5,?6,?7)",params![addr,action,comment,host.manager,Timestamp::now().as_second(),marker,zone])?;
            Ok(c.last_insert_rowid())
        })).await
            },
        ).await.map_err(|e|ApiError::bad_request(e.to_string()))?;
        ok_value(json!({"id":id}))
    }).await
}

pub async fn delete_ip_rule(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        if !state.full_host_access {
            return Err(ApiError::forbidden("Linux host access required"));
        }
        let ip = client_ip(&headers);
        crate::ops::run_audited(
            &state.db,
            "firewall",
            "firewall",
            "delete",
            &format!("ip#{id}"),
            &user.username,
            &ip,
            || async {
                super::safety::ensure_idle(&state)?;
                let (addr, action, manager, marker, zone): (
                    String,
                    String,
                    String,
                    String,
                    String,
                ) = state.db.with_conn(|c| {
                    Ok(c.query_row(
            "SELECT address,action,backend,marker,zone FROM firewall_ip_rules WHERE id=?1",[id],
            |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)))?)
                })?;
                let host = Host::detect().await;
                ensure!(
                    host.manager == manager && marker.starts_with("armilore-ip-"),
                    "cannot verify ownership of this IP rule"
                );
                if action == "allow" && host.enabled {
                    super::check_management_access(&state, "1:65535", "tcp", "deny", &addr, &ip)?;
                }
                let steps = ip_steps(&host, &addr, &action, &marker, &zone)?;
                apply_steps(&steps, true, || {
                    state.db.with_conn(|c| {
                        ensure!(
                            c.execute(
                                "DELETE FROM firewall_ip_rules WHERE id=?1 AND marker=?2",
                                params![id, marker]
                            )? == 1,
                            "rule changed during removal"
                        );
                        Ok(())
                    })
                })
                .await
            },
        )
        .await?;
        ok_value(json!({"deleted":id}))
    })
    .await
}

// ---------------------------------------------------------------------------
// 3. ICMP Ping Toggle & Fail2ban Intrusion Prevention
// ---------------------------------------------------------------------------

pub async fn ping_status(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let current = if state.full_host_access {
        std::fs::read_to_string("/proc/sys/net/ipv4/icmp_echo_ignore_all")
            .ok()
            .and_then(|s| match s.trim() {
                "0" => Some(true),
                "1" => Some(false),
                _ => None,
            })
    } else {
        None
    };
    ok_value(json!({
        "available":current.is_some(),
        "editable":current.is_some(),
        "ping_enabled":current
    }))
}

#[derive(Deserialize)]
pub struct TogglePingRequest {
    enabled: bool,
}

pub async fn toggle_ping(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<TogglePingRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        if !state.full_host_access {
            return Err(ApiError::forbidden("Linux host access required"));
        }
        let val = if req.enabled { "0" } else { "1" };
        let ip = client_ip(&headers);
        crate::ops::run_audited(
            &state.db,
            "firewall",
            "firewall",
            "toggle",
            if req.enabled { "ping:on" } else { "ping:off" },
            &user.username,
            &ip,
            || async {
                super::safety::ensure_idle(&state)?;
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
        .map_err(|e| ApiError::bad_request(e.to_string()))?;

        ok_value(json!({ "ping_enabled": req.enabled }))
    })
    .await
}

pub async fn fail2ban_status(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    if !state.full_host_access {
        return ok_value(json!({
            "installed": false,
            "running": false,
            "jails": [],
            "sshd_banned": [],
            "maxretry": 5,
            "bantime": 3600,
            "findtime": 600
        }));
    }
    let installed = FsPath::new("/usr/bin/fail2ban-client").is_file()
        || FsPath::new("/usr/local/bin/fail2ban-client").is_file();
    let (running, status_out) = exec_cmd("fail2ban-client", &["status"])
        .await
        .unwrap_or((false, String::new()));
    let mut jails = Vec::new();
    for line in status_out.lines() {
        if let Some((_, list)) = line.split_once("Jail list:") {
            jails = list
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect();
        }
    }
    let mut sshd_banned = Vec::new();
    if running
        && jails.iter().any(|j| j == "sshd")
        && let Ok((true, jail_out)) = exec_cmd("fail2ban-client", &["status", "sshd"]).await
    {
        for line in jail_out.lines() {
            if let Some((_, ips)) = line.split_once("Banned IP list:") {
                sshd_banned = ips.split_whitespace().map(str::to_string).collect();
            }
        }
    }
    let (maxretry, bantime, findtime) = read_fail2ban_jail_settings();
    ok_value(json!({
        "installed": installed,
        "running": running,
        "jails": jails,
        "sshd_banned": sshd_banned,
        "maxretry": maxretry,
        "bantime": bantime,
        "findtime": findtime
    }))
}

fn parse_fail2ban_jail_ini(raw: &str) -> (u32, u32, u32) {
    let mut maxretry = 5u32;
    let mut bantime = 3600u32;
    let mut findtime = 600u32;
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
    for path in [
        "/etc/fail2ban/jail.d/armilore-sshd.local",
        "/etc/fail2ban/jail.local",
    ] {
        if let Ok(raw) = std::fs::read_to_string(path) {
            return parse_fail2ban_jail_ini(&raw);
        }
    }
    (5, 3600, 600)
}

#[derive(Deserialize)]
pub struct Fail2banActionRequest {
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

pub async fn fail2ban_operate(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Fail2banActionRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
    if !state.full_host_access {
        return Err(ApiError::forbidden("Fail2ban requires Linux host access"));
    }
    let jail = req.jail.trim();
    if jail.is_empty()
        || !jail
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(ApiError::bad_request("invalid fail2ban jail name"));
    }
    let ip_client = client_ip(&headers);
    let act = req.action.trim().to_ascii_lowercase();
    crate::ops::run_audited(
        &state.db,
        "firewall",
        "firewall",
        &act,
        &format!("fail2ban:{jail}"),
        &user.username,
        &ip_client,
        || async {
            super::safety::ensure_idle(&state)?;
            match act.as_str() {
                "start" | "stop" | "restart" => {
                    let (ok, out) = exec_cmd("systemctl", &[&act, "fail2ban"]).await?;
                    ensure!(ok, "systemctl {act} fail2ban failed: {out}");
                    Ok(())
                }
                "ban" | "unban" => {
                    let target_ip = IpAddr::from_str(req.ip.trim())
                        .map_err(|_| anyhow::anyhow!("valid IP required"))?
                        .to_string();
                    if act=="ban"{super::check_management_access(&state,"1:65535","tcp","deny",&target_ip,&ip_client)?;}
                    let sub = if act == "ban" { "banip" } else { "unbanip" };
                    let (ok, out) = exec_cmd("fail2ban-client", &["set", jail, sub, &target_ip]).await?;
                    ensure!(ok, "fail2ban-client {sub} failed: {out}");
                    Ok(())
                }
                "save_jail" => {
                    let maxretry = req.maxretry.clamp(2, 50);
                    let bantime = req.bantime.clamp(60, 86400 * 30);
                    let findtime = req.findtime.clamp(60, 86400);
                    let conf = format!(
                        "# Managed by Armilore\n[{jail}]\nenabled = true\nmaxretry = {maxretry}\nbantime = {bantime}\nfindtime = {findtime}\n"
                    );
                    let path = FsPath::new("/etc/fail2ban/jail.d/armilore-sshd.local");
                    if let Some(p) = path.parent() {
                        std::fs::create_dir_all(p)?;
                    }
                    ensure!(jail=="sshd","only SSH jail thresholds can be edited");
                    let mut previous=crate::ops::FileBackup::capture_optional(&[path])?;
                    previous.apply_writes(&[(path,conf.as_bytes())])?;
                    let result=async{
                        for arg in ["-t","reload"]{
                            let (ok,out)=exec_cmd("fail2ban-client",&[arg]).await?;
                            ensure!(ok,"fail2ban {arg} failed: {out}");
                        }
                        Ok::<_,anyhow::Error>(())
                    }.await;
                    if let Err(e)=result{
                        previous.rollback()?;
                        let (ok,out)=exec_cmd("fail2ban-client",&["reload"]).await?;
                        ensure!(ok,"{e}; rollback reload failed: {out}");
                        return Err(e);
                    }
                    Ok(())
                }
                other => bail!("unsupported fail2ban action: {other}"),
            }
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(json!({ "ok": true }))
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_saved_fail2ban_jail_thresholds() {
        let raw = "# Managed by Armilore\n[sshd]\nenabled = true\nmaxretry = 3\nbantime = 86400\nfindtime = 900\n";
        assert_eq!(parse_fail2ban_jail_ini(raw), (3, 86400, 900));
    }
}
