//! Host Logs: Linux `journalctl` and Windows Event Log backend.

use super::common::default_page_usize;
#[cfg(any(target_os = "linux", target_os = "windows"))]
use crate::http::error::ApiError;
use crate::http::error::{ApiResult, ok_value};
use crate::http::extract::AdminUser;
use axum::extract::Query;
#[cfg(target_os = "windows")]
use jiff::{SignedDuration, civil::DateTime};
#[cfg(any(target_os = "linux", target_os = "windows"))]
use jiff::{Timestamp, tz::TimeZone};
use serde::{Deserialize, Serialize};
#[cfg(any(target_os = "linux", target_os = "windows"))]
use serde_json::Value;
use serde_json::json;
#[cfg(any(target_os = "linux", target_os = "windows"))]
use std::collections::BTreeSet;

#[derive(Deserialize)]
pub struct HostLogsQuery {
    #[serde(default)]
    priority: String,
    #[serde(default)]
    service: String,
    #[serde(default)]
    search: String,
    #[serde(default)]
    since: String,
    #[serde(default = "default_page_usize")]
    page: usize,
    #[serde(default = "default_host_page_size")]
    page_size: usize,
}

fn default_host_page_size() -> usize {
    50
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
#[derive(Serialize)]
struct HostLogItem {
    time: String,
    priority: String,
    service: String,
    message: String,
}

#[cfg(target_os = "linux")]
fn normalize_syslog_priority(raw: &str) -> &'static str {
    match raw.trim() {
        "0" | "emerg" => "emerg",
        "1" | "alert" => "alert",
        "2" | "crit" => "crit",
        "3" | "err" | "error" => "error",
        "4" | "warning" | "warn" => "warning",
        "5" | "notice" => "notice",
        "6" | "info" | "information" => "info",
        "7" | "debug" => "debug",
        _ => "info",
    }
}

pub async fn list_host_logs(Query(q): Query<HostLogsQuery>, _: AdminUser) -> ApiResult {
    let page = q.page.max(1);
    let page_size = q.page_size.clamp(20, 200);

    #[cfg(target_os = "linux")]
    {
        list_host_logs_linux(q, page, page_size).await
    }

    #[cfg(target_os = "windows")]
    {
        list_host_logs_windows(q, page, page_size).await
    }

    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = (q, page, page_size);
        ok_value(json!({
            "available": false,
            "backend": "unsupported",
            "version": "",
            "services": [],
            "items": [],
            "total": 0,
            "page": 1,
            "page_size": 50
        }))
    }
}

#[cfg(target_os = "linux")]
async fn list_host_logs_linux(q: HostLogsQuery, page: usize, page_size: usize) -> ApiResult {
    use tokio::process::Command;

    let ver_out = tokio::time::timeout(
        std::time::Duration::from_secs(4),
        Command::new("journalctl")
            .arg("--version")
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| ApiError::internal("journalctl version timed out"))?;
    let Ok(ver_out) = ver_out else {
        return ok_value(json!({
            "available": false,
            "backend": "journalctl",
            "version": "",
            "services": [],
            "items": [],
            "total": 0,
            "page": page,
            "page_size": page_size
        }));
    };
    let version = String::from_utf8_lossy(&ver_out.stdout)
        .lines()
        .next()
        .unwrap_or("systemd")
        .trim()
        .to_string();

    let mut args = vec![
        "--output=json".to_string(),
        "--no-pager".to_string(),
        "-r".to_string(),
        "-n".to_string(),
        "600".to_string(),
    ];
    let prio_num = match q.priority.trim() {
        "emerg" => Some("0"),
        "alert" => Some("1"),
        "crit" => Some("2"),
        "error" => Some("3"),
        "warning" => Some("4"),
        "notice" => Some("5"),
        "info" => Some("6"),
        "debug" => Some("7"),
        _ => None,
    };
    if let Some(p) = prio_num {
        args.push("-p".to_string());
        args.push(format!("{p}..{p}"));
    }
    let service = q.service.trim();
    if !service.is_empty() {
        if service.len() > 255 || service.chars().any(char::is_control) {
            return Err(ApiError::bad_request("invalid service name"));
        }
        // Values offered by the selector can be unit names or syslog identifiers.
        if service.contains('.')
            && service.chars().all(|c| {
                c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '@' | ':' | '\\')
            })
        {
            args.push(format!("_SYSTEMD_UNIT={service}"));
            args.push("+".into());
        }
        args.push(format!("SYSLOG_IDENTIFIER={service}"));
    }
    let since = q.since.trim();
    if matches!(since, "1h" | "6h" | "24h" | "7d") {
        let spec = match since {
            "1h" => "1 hour ago",
            "6h" => "6 hours ago",
            "24h" => "24 hours ago",
            _ => "7 days ago",
        };
        args.push("--since".to_string());
        args.push(spec.to_string());
    }

    let out = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        Command::new("journalctl")
            .args(&args)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| ApiError::internal("journalctl timed out"))?
    .map_err(|e| ApiError::internal(e.to_string()))?;
    if !out.status.success() {
        return Err(ApiError::internal(
            String::from_utf8_lossy(&out.stderr)
                .chars()
                .take(512)
                .collect::<String>(),
        ));
    }

    let needle = q.search.trim().to_lowercase();
    let mut services_set = BTreeSet::new();
    if !service.is_empty() {
        services_set.insert(service.to_owned());
    }
    let mut all_items = Vec::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let svc = v
            .get("_SYSTEMD_UNIT")
            .or_else(|| v.get("SYSLOG_IDENTIFIER"))
            .and_then(Value::as_str)
            .unwrap_or("system")
            .to_string();
        if !service.is_empty() && svc != service {
            continue;
        }
        if !svc.is_empty() {
            services_set.insert(svc.clone());
        }
        let msg = match v.get("MESSAGE") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Array(arr)) => {
                let bytes: Vec<u8> = arr
                    .iter()
                    .filter_map(|x| x.as_u64().map(|n| n as u8))
                    .collect();
                String::from_utf8_lossy(&bytes).into_owned()
            }
            _ => String::new(),
        };
        let prio =
            normalize_syslog_priority(v.get("PRIORITY").and_then(Value::as_str).unwrap_or("6"))
                .to_string();
        let ts_us = v
            .get("__REALTIME_TIMESTAMP")
            .and_then(Value::as_str)
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        let time = Timestamp::from_microsecond(ts_us)
            .map(|dt| {
                TimeZone::system()
                    .to_datetime(dt)
                    .strftime("%Y-%m-%d %H:%M:%S")
                    .to_string()
            })
            .unwrap_or_default();

        if !needle.is_empty()
            && !msg.to_lowercase().contains(&needle)
            && !svc.to_lowercase().contains(&needle)
        {
            continue;
        }
        all_items.push(HostLogItem {
            time,
            priority: prio,
            service: svc,
            message: msg,
        });
    }

    let total = all_items.len();
    let start = (page - 1).saturating_mul(page_size).min(total);
    let end = (start + page_size).min(total);
    let services: Vec<String> = services_set.into_iter().collect();

    ok_value(json!({
        "available": true,
        "backend": "journalctl",
        "version": version,
        "services": services,
        "items": all_items[start..end],
        "total": total,
        "page": page,
        "page_size": page_size
    }))
}

#[cfg(target_os = "windows")]
async fn list_host_logs_windows(q: HostLogsQuery, page: usize, page_size: usize) -> ApiResult {
    use tokio::process::Command;

    let ps_script = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ErrorActionPreference='Stop'; $ev = Get-WinEvent -LogName System -MaxEvents 200 | ForEach-Object { [PSCustomObject]@{ time = $_.TimeCreated.ToString('yyyy-MM-dd HH:mm:ss'); level = [int]$_.Level; service = $_.ProviderName; message = ($_.Message -replace '\\r?\\n', ' ') } }; if ($ev) { $ev | ConvertTo-Json -Compress } else { '[]' }";
    let out = tokio::time::timeout(
        std::time::Duration::from_secs(6),
        Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", ps_script])
            .creation_flags(0x08000000)
            .kill_on_drop(true)
            .output(),
    )
    .await;

    let out = out
        .map_err(|_| ApiError::internal("Windows Event Log request timed out"))?
        .map_err(|e| ApiError::internal(e.to_string()))?;
    if !out.status.success() {
        return Err(ApiError::internal(
            "could not read Windows System Event Log",
        ));
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    let parsed = match serde_json::from_str::<Value>(raw.trim()) {
        Ok(Value::Array(rows)) => rows,
        Ok(item @ Value::Object(_)) => vec![item],
        _ => return Err(ApiError::internal("invalid Windows Event Log response")),
    };

    let cutoff = match q.since.trim() {
        "1h" => Some(Timestamp::now() - SignedDuration::from_hours(1)),
        "6h" => Some(Timestamp::now() - SignedDuration::from_hours(6)),
        "24h" => Some(Timestamp::now() - SignedDuration::from_hours(24)),
        "7d" => Some(Timestamp::now() - SignedDuration::from_hours(7 * 24)),
        _ => None,
    };
    let needle = q.search.trim().to_lowercase();
    let filter_service = q.service.trim();
    let filter_prio = q.priority.trim();
    let mut services_set = BTreeSet::new();
    let mut all_items = Vec::new();

    for row in parsed {
        let svc = row
            .get("service")
            .and_then(Value::as_str)
            .unwrap_or("System")
            .to_string();
        if !svc.is_empty() {
            services_set.insert(svc.clone());
        }
        let lvl = row.get("level").and_then(Value::as_i64).unwrap_or(4);
        let prio = match lvl {
            1 => "crit",
            2 => "error",
            3 => "warning",
            5 => "debug",
            _ => "info",
        }
        .to_string();
        let time = row
            .get("time")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let msg = row
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();

        if let Some(limit) = cutoff
            && let Ok(ndt) = DateTime::strptime("%Y-%m-%d %H:%M:%S", &time)
            && let Ok(ev_time) = TimeZone::system().to_ambiguous_timestamp(ndt).unambiguous()
            && ev_time < limit
        {
            continue;
        }

        if !filter_prio.is_empty() && prio != filter_prio {
            continue;
        }
        if !filter_service.is_empty() && svc != filter_service {
            continue;
        }
        if !needle.is_empty()
            && !msg.to_lowercase().contains(&needle)
            && !svc.to_lowercase().contains(&needle)
        {
            continue;
        }
        all_items.push(HostLogItem {
            time,
            priority: prio,
            service: svc,
            message: msg,
        });
    }

    let total = all_items.len();
    let start = (page - 1).saturating_mul(page_size).min(total);
    let end = (start + page_size).min(total);
    let services: Vec<String> = services_set.into_iter().collect();

    ok_value(json!({
        "available": true,
        "backend": "windows-eventlog",
        "version": "Windows System Event Log",
        "services": services,
        "items": all_items[start..end],
        "total": total,
        "page": page,
        "page_size": page_size
    }))
}
