//! Keep remote management scoped to individual, agent-owned input rules. The
//! node owns its ledger, so re-enrollment cannot turn unrelated rules into ours.
use super::{
    CreateFirewallRuleRequest, ManagedFirewallRule as Rule,
    backend::{self, Host},
};
use crate::config::Layout;
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

const MAX_RULES: usize = 4096;

fn ledger_path(layout: &Layout) -> Result<PathBuf> {
    for dir in [layout.root.join("panel"), layout.data_dir.clone()] {
        if dir.try_exists()? {
            ensure!(
                dir.symlink_metadata()?.is_dir(),
                "invalid agent data directory"
            );
        }
        ensure!(!dir.is_symlink(), "invalid agent data link");
    }
    Ok(layout.data_dir.join("agent-firewall.json"))
}

fn read(path: &Path) -> Result<Vec<Rule>> {
    let meta = match path.symlink_metadata() {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    ensure!(
        meta.is_file() && meta.len() <= 8 * 1024 * 1024,
        "invalid firewall ledger"
    );
    let mut rows: Vec<Rule> = serde_json::from_slice(&fs::read(path)?)?;
    ensure!(rows.len() <= MAX_RULES, "too many stored rules");
    for row in &mut rows {
        ensure!(
            row.marker.starts_with("armilore-agent-")
                && row.port == super::validate_port(&row.port)?
                && row.action == super::validate_action(&row.action)?
                && row.protocol == super::validate_protocol(&row.protocol)?
                && row.source == super::validate_source(&row.source)?,
            "invalid stored rule"
        );
        row.verified = false;
        row.restorable = false;
        row.forgettable = false;
    }
    Ok(rows)
}

pub(crate) async fn status(layout: &Layout) -> Result<Value> {
    let _guard = crate::ops::lock_resource("firewall").await;
    let host = Host::detect().await;
    let mut rules = read(&ledger_path(layout)?)?;
    backend::refresh(&host, &mut rules).await;
    Ok(json!({
        "backend":host.manager,"enabled":host.switch_enabled(),
        "editable":cfg!(target_os="linux") && matches!(host.manager,"iptables"|"ufw"|"firewalld"),
        "managed_rules":rules
    }))
}

async fn protect_access(layout: &Layout, rule: &Rule, listen: u16, ssh: u16) -> Result<()> {
    if rule.protocol == "udp" {
        return Ok(());
    }
    let (start, end) = rule
        .port
        .split_once(':')
        .unwrap_or((&rule.port, &rule.port));
    let ports = start.parse::<u16>()?..=end.parse::<u16>()?;
    let mut reserved = vec![22, ssh, listen, 18080];
    let cfg = layout.config_path();
    if cfg.try_exists()? {
        let panel: crate::config::PanelConfig = serde_json::from_slice(&fs::read(cfg)?)?;
        reserved.push(panel.listen.parse::<std::net::SocketAddr>()?.port());
    }
    if let Ok((true, config)) = super::run_cmd("sshd", &["-T".into()]).await {
        for line in config.lines() {
            if let Some(port) = line
                .strip_prefix("port ")
                .and_then(|p| p.parse::<u16>().ok())
            {
                reserved.push(port);
            }
        }
    }
    ensure!(
        !reserved.iter().any(|p| ports.contains(p)),
        "agent, panel and SSH management ports are reserved"
    );
    Ok(())
}

pub(crate) async fn change(
    layout: &Layout,
    listen: u16,
    method: &str,
    params: Value,
) -> Result<Value> {
    ensure!(
        cfg!(target_os = "linux"),
        "remote firewall changes require Linux"
    );
    let _guard = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        crate::ops::lock_resource("firewall"),
    )
    .await
    .context("firewall is busy; refresh before retrying")?;
    let path = ledger_path(layout)?;
    let mut rules = read(&path)?;
    let original = serde_json::to_vec(&rules)?;
    let ssh = params["ssh_port"]
        .as_u64()
        .and_then(|p| u16::try_from(p).ok())
        .filter(|p| *p > 0)
        .context("missing SSH management port")?;
    let host = Host::detect().await;
    ensure!(
        matches!(host.manager, "ufw" | "iptables" | "firewalld")
            && params["backend"].as_str() == Some(host.manager),
        "firewall manager changed; refresh before retrying"
    );
    let delete = method == "firewall.delete";
    let mut rule = match method {
        "firewall.create" => {
            ensure!(rules.len() < MAX_RULES, "too many managed rules");
            let req: CreateFirewallRuleRequest = serde_json::from_value(params)?;
            let port = super::validate_port(&req.port)?;
            let source = super::validate_source(&req.source)?;
            let action = super::validate_action(&req.action)?;
            let protocol = super::validate_protocol(&req.protocol)?;
            ensure!(
                !rules.iter().any(|r| r.backend == host.manager
                    && r.port == port
                    && r.source == source
                    && (r.protocol == protocol || r.protocol == "any" || protocol == "any")),
                "overlapping managed rule"
            );
            Rule {
                id: rules
                    .iter()
                    .map(|r| r.id)
                    .max()
                    .unwrap_or(0)
                    .checked_add(1)
                    .context("invalid rule ID")?,
                port,
                source,
                action,
                protocol,
                comment: super::validate_comment(&req.comment)?,
                created_at: jiff::Timestamp::now().as_second(),
                backend: host.manager.to_owned(),
                marker: format!("armilore-agent-{}", uuid::Uuid::new_v4().simple()),
                zone: if host.manager == "firewalld" {
                    backend::default_zone().await?
                } else {
                    String::new()
                },
                verified: false,
                restorable: false,
                forgettable: false,
            }
        }
        "firewall.delete" | "firewall.restore" | "firewall.forget" => {
            let marker = params["marker"]
                .as_str()
                .context("missing rule identifier")?;
            let idx = rules
                .iter()
                .position(|r| r.marker == marker)
                .context("rule no longer exists")?;
            let mut stored = rules.remove(idx);
            ensure!(host.owns(&stored), "rule belongs to another manager");
            if method == "firewall.forget" {
                backend::refresh(&host, std::slice::from_mut(&mut stored)).await;
                ensure!(
                    stored.forgettable && !stored.verified,
                    "host rule is still active or could not be checked"
                );
                backend::verify_absent(&stored).await?;
                crate::ops::write_atomic(&path, &serde_json::to_vec(&rules)?)?;
                return Ok(json!({"removed_record":marker}));
            }
            if delete {
                backend::refresh(&host, std::slice::from_mut(&mut stored)).await;
                ensure!(stored.verified, "cannot verify the exact rule on this host");
            } else {
                let missing = host
                    .missing_protocols(&stored)
                    .context("edited or foreign rule")?;
                let protocol = match missing.as_slice() {
                    [] => bail!("rule already present"),
                    [single] => (*single).to_owned(),
                    _ => "any".to_owned(),
                };
                stored.protocol = protocol;
            }
            stored
        }
        _ => bail!("unsupported firewall action"),
    };
    protect_access(layout, &rule, listen, ssh).await?;
    rule.verified = false;
    let next = if method == "firewall.restore" {
        None
    } else {
        if !delete {
            rules.insert(0, rule.clone());
        }
        let bytes = serde_json::to_vec(&rules)?;
        ensure!(bytes.len() <= 8 * 1024 * 1024, "firewall ledger too large");
        Some(bytes)
    };
    // Reserve the marker before adding a rule. Interrupted additions remain
    // visible and can be verified, repaired or forgotten on the next visit.
    // firewalld rich rules have no unique comment marker. Never register
    // an existing external rule merely because its fields happen to match.
    let reserve = method == "firewall.create" && host.manager != "firewalld";
    if method == "firewall.create" && !reserve {
        backend::verify_absent(&rule).await?;
    }
    if reserve && let Some(bytes) = next.as_ref() {
        crate::ops::write_atomic(&path, bytes)?;
    }
    if let Err(e) = backend::change(&host, &rule, delete).await {
        if reserve {
            let checked = Host::detect().await;
            let mut current = rule.clone();
            backend::refresh(&checked, std::slice::from_mut(&mut current)).await;
            if current.forgettable && backend::verify_absent(&current).await.is_ok() {
                crate::ops::write_atomic(&path, &original).with_context(|| {
                    format!("could not remove unused marker after failure: {e}")
                })?;
            }
        }
        return Err(e);
    }
    if !reserve
        && let Some(bytes) = next
        && let Err(e) = crate::ops::write_atomic(&path, &bytes)
    {
        backend::change(&host, &rule, !delete)
            .await
            .with_context(|| format!("ledger write failed: {e}; could not undo rule change"))?;
        return Err(e);
    }
    Ok(json!({"marker":rule.marker,"backend":host.manager}))
}
