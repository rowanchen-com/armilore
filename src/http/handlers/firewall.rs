//! Firewall status, read-only. Probes ufw, firewalld, iptables, ip6tables and nftables
//! with a 3-second timeout each, and parses `INPUT` rules from the iptables output.

use crate::http::error::{ApiResult, ok_value};
use crate::http::extract::AdminUser;
use crate::state::AppState;
use axum::extract::State;
use serde_json::json;
use std::time::Duration;
use tokio::process::Command;

/// Bytes of raw tool output kept in a report.
const MAX_REPORT_BYTES: usize = 256 * 1024;

pub async fn firewall_status(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    if !state.full_host_access {
        return ok_value(json!({
            "backend": "unavailable",
            "enabled": false,
            "rules": [],
            "reports": []
        }));
    }
    let mut reports = Vec::new();
    let mut rules = Vec::new();
    let mut backends = Vec::new();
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
        let active = match binary {
            "ufw" => text.starts_with("Status: active"),
            "firewall-cmd" => true,
            "nft" => text.contains("hook input") || text.contains("hook forward"),
            _ => text
                .lines()
                .any(|l| l.starts_with("-A ") || l.ends_with(" DROP")),
        };
        if active {
            backends.push(binary);
        }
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
    ok_value(json!({
        "backend": backends.join(" · "),
        "enabled": !backends.is_empty(),
        "rules": rules,
        "reports": reports
    }))
}
