//! Read-only inventory shared by the panel and MCP.
use super::{Host, backend, management, ping_status, rules};
use crate::{ops::capture_output, state::AppState};
use anyhow::Result;
use futures_util::future::join_all;
use serde_json::{Value, json};
use tokio::process::Command;

const MAX_REPORT_BYTES: usize = 256 * 1024;

pub(crate) async fn collect_firewall_status(state: &AppState) -> Result<Value> {
    let mut managed_rules = rules::list_managed_rules(state)?;
    let (host, ssh_ports) = tokio::join!(Host::detect(), management::ssh_ports());
    let (_, (rules, reports)) =
        tokio::join!(backend::refresh(&host, &mut managed_rules), diagnostics());
    Ok(json!({
        "backend": host.manager,
        "input_policy":super::exposure::policy(&host).await,
        "enabled": host.switch_enabled(),
        "toggleable": host.toggle,
        "can_forget": true,
        "editable": host.editable(),
        "forwardable": host.forwardable(),
        "ping_enabled": ping_status(),
        "ssh_ports": ssh_ports,
        "panel_ports": management::panel_ports(state)?,
        "managed_rules": managed_rules,
        "rules": rules,
        "reports": reports
    }))
}

async fn diagnostics() -> (Vec<Value>, Vec<Value>) {
    let tools = [
        ("ufw", &["status", "numbered"][..]),
        ("firewall-cmd", &["--list-all-zones"][..]),
        ("iptables", &["-w", "2", "-S"][..]),
        ("ip6tables", &["-w", "2", "-S"][..]),
        ("nft", &["list", "ruleset"][..]),
    ];
    let outputs = join_all(tools.into_iter().map(|(binary, args)| async move {
        let mut cmd = Command::new(binary);
        cmd.args(args).env("LC_ALL", "C");
        (binary, capture_output(&mut cmd, 3, MAX_REPORT_BYTES).await)
    }))
    .await;
    let mut reports = Vec::new();
    let mut rules = Vec::new();
    for (binary, result) in outputs {
        let (bytes, truncated) = match result {
            Ok(report) => report,
            Err(e)
                if e.downcast_ref::<std::io::Error>()
                    .is_some_and(|io| io.kind() == std::io::ErrorKind::NotFound) =>
            {
                continue;
            }
            Err(_) => {
                reports.push(json!({ "tool": binary, "error": true, "text": "" }));
                continue;
            }
        };
        let text = String::from_utf8_lossy(&bytes);
        if matches!(binary, "iptables" | "ip6tables") {
            // Never present a truncated, partially read rule as a complete policy.
            let complete = if truncated {
                text.rsplit_once('\n').map_or("", |(lines, _)| lines)
            } else {
                &text
            };
            rules.extend(
                complete
                    .lines()
                    .filter(|l| l.starts_with("-A INPUT "))
                    .take(500)
                    .map(|line| input_summary(binary, line)),
            );
        }
        reports
            .push(json!({ "tool": binary, "text": text, "error": false, "truncated": truncated }));
    }
    (rules, reports)
}

fn input_summary(binary: &str, line: &str) -> Value {
    // Preserve negation (notably our own "! --dports ... -j DROP" policy).
    // Quoted comments can contain text resembling a flag or jump target.
    let mut quoted = false;
    let tokens: Vec<_> = line
        .split_whitespace()
        .filter(|word| {
            let in_quote = quoted;
            if word.starts_with('"') {
                quoted = true;
            }
            if word.ends_with('"') && !word.ends_with("\\\"") {
                quoted = false;
            }
            !in_quote && !word.starts_with('"')
        })
        .collect();
    let value = |keys: &[&str], default: &str| {
        let Some(i) = tokens.iter().position(|key| keys.contains(key)) else {
            return default.to_owned();
        };
        let Some(v) = tokens.get(i + 1) else {
            return default.to_owned();
        };
        if i > 0 && tokens[i - 1] == "!" {
            format!("!{v}")
        } else {
            (*v).to_owned()
        }
    };
    let port = value(
        &[
            "--dport",
            "--dports",
            "--destination-port",
            "--destination-ports",
        ],
        "*",
    );
    let protocol = value(&["-p"], "*");
    json!({
        "port": format!("{port}/{protocol}"),
        "action": value(&["-j", "-g"], "—"),
        "source": value(&["-s"], "*"),
        "comment": binary
    })
}
