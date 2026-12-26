//! Host SSH Login Logs: Linux OpenSSH auth log parser and formula-safe CSV export.

use super::common::default_page_usize;
#[cfg(target_os = "linux")]
use super::common::read_log_tail;
#[cfg(any(target_os = "linux", test))]
use crate::db::classify_ip_location;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::AdminUser;
use axum::extract::Query;
use axum::http::{StatusCode, header};
use axum::response::Response;
#[cfg(any(target_os = "linux", test))]
use chrono::{DateTime, Local, NaiveDateTime};
use serde::{Deserialize, Serialize};
use serde_json::json;
#[cfg(target_os = "linux")]
use std::path::Path;

#[derive(Deserialize)]
pub struct SshLogsQuery {
    #[serde(default)]
    status: String,
    #[serde(default)]
    search: String,
    #[serde(default = "default_page_usize")]
    page: usize,
    #[serde(default = "default_ssh_page_size")]
    page_size: usize,
}

fn default_ssh_page_size() -> usize {
    20
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
struct SshLoginEntry {
    ip: String,
    location: String,
    port: String,
    method: String,
    user: String,
    status: String,
    time: String,
}

/// Parses a single OpenSSH `sshd` log line (ISO-8601 journalctl format or traditional syslog format).
#[cfg(any(target_os = "linux", test))]
fn parse_sshd_line(line: &str) -> Option<SshLoginEntry> {
    if !line.contains("sshd") {
        return None;
    }
    let idx = line.find("sshd")?;
    let time = parse_syslog_timestamp(line[..idx].trim());
    let msg_start = line[idx..].find(": ")? + idx + 2;
    let msg = line[msg_start..].trim();

    if let Some(rest) = msg.strip_prefix("Accepted ") {
        let mut parts = rest.split_whitespace();
        let method = parts.next()?.to_string();
        if parts.next()? != "for" {
            return None;
        }
        let user = parts.next()?.to_string();
        let (ip, port) = extract_from_ip_port(rest)?;
        return Some(SshLoginEntry {
            location: classify_ip_location(&ip),
            ip,
            port,
            method,
            user,
            status: "success".to_string(),
            time,
        });
    }

    if let Some(rest) = msg.strip_prefix("Failed ") {
        let mut parts = rest.split_whitespace();
        let method = parts.next()?.to_string();
        if parts.next()? != "for" {
            return None;
        }
        let first = parts.next()?;
        let user = if first == "invalid" && parts.next() == Some("user") {
            parts.next().unwrap_or("").to_string()
        } else {
            first.to_string()
        };
        let (ip, port) = extract_from_ip_port(rest)?;
        return Some(SshLoginEntry {
            location: classify_ip_location(&ip),
            ip,
            port,
            method,
            user,
            status: "failed".to_string(),
            time,
        });
    }

    if let Some(rest) = msg.strip_prefix("Invalid user ") {
        let user = rest.split_whitespace().next().unwrap_or("").to_string();
        let (ip, port) = extract_from_ip_port(rest)?;
        return Some(SshLoginEntry {
            location: classify_ip_location(&ip),
            ip,
            port,
            method: String::new(),
            user,
            status: "failed".to_string(),
            time,
        });
    }

    if msg.starts_with("Connection closed by authenticating user ")
        || msg.starts_with("Disconnected from authenticating user ")
    {
        let (_, details) = msg.split_once("authenticating user ")?;
        let mut tokens = details.split_whitespace();
        let user = tokens.next()?.to_owned();
        let ip = tokens.next()?.to_owned();
        if tokens.next()? != "port" {
            return None;
        }
        let port = tokens.next()?.to_owned();
        if ip.parse::<std::net::IpAddr>().is_ok() {
            return Some(SshLoginEntry {
                location: classify_ip_location(&ip),
                ip,
                port,
                method: String::new(),
                user,
                status: "failed".to_string(),
                time,
            });
        }
    }

    None
}

#[cfg(any(target_os = "linux", test))]
fn extract_from_ip_port(text: &str) -> Option<(String, String)> {
    let tokens: Vec<&str> = text.split_whitespace().collect();
    let from_pos = tokens.iter().position(|&t| t == "from")?;
    let ip = tokens.get(from_pos + 1)?.to_string();
    if ip.parse::<std::net::IpAddr>().is_err() {
        return None;
    }
    let port = if tokens.get(from_pos + 2) == Some(&"port") {
        tokens.get(from_pos + 3).copied().unwrap_or("").to_string()
    } else {
        String::new()
    };
    Some((ip, port))
}

#[cfg(any(target_os = "linux", test))]
fn parse_syslog_timestamp(prefix: &str) -> String {
    // ISO-8601 prefix e.g. `2026-12-25T21:47:05+08:00 host` or `2026-12-25 21:47:05 host`
    let first = prefix.split_whitespace().next().unwrap_or("");
    if let Ok(dt) = DateTime::parse_from_rfc3339(first)
        .or_else(|_| DateTime::parse_from_str(first, "%Y-%m-%dT%H:%M:%S%.f%z"))
    {
        return dt
            .with_timezone(&Local)
            .format("%Y-%m-%d %H:%M:%S")
            .to_string();
    }
    if let Some(second) = prefix.split_whitespace().nth(1)
        && let Ok(dt) =
            NaiveDateTime::parse_from_str(&format!("{first} {second}"), "%Y-%m-%d %H:%M:%S")
    {
        return dt.format("%Y-%m-%d %H:%M:%S").to_string();
    }
    // Traditional syslog `Dec 25 21:47:05 host`
    let parts: Vec<&str> = prefix.split_whitespace().collect();
    if parts.len() >= 3 {
        use chrono::Datelike;
        let now = Local::now();
        for year in [now.year(), now.year() - 1] {
            let candidate = format!("{year} {} {} {}", parts[0], parts[1], parts[2]);
            if let Ok(ndt) = NaiveDateTime::parse_from_str(&candidate, "%Y %b %e %H:%M:%S")
                && ndt <= now.naive_local() + chrono::Duration::days(1)
            {
                return ndt.format("%Y-%m-%d %H:%M:%S").to_string();
            }
        }
    }
    prefix.to_string()
}

async fn collect_ssh_entries() -> (bool, Vec<SshLoginEntry>) {
    #[cfg(target_os = "linux")]
    {
        use tokio::process::Command;
        let mut raw_text = String::new();
        let mut available = false;
        if let Ok(Ok(out)) = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            Command::new("journalctl")
                .args([
                    "-u",
                    "ssh",
                    "-u",
                    "sshd",
                    "--output=short-iso",
                    "--no-pager",
                    "-n",
                    "2000",
                ])
                .kill_on_drop(true)
                .output(),
        )
        .await
            && out.status.success()
        {
            available = true;
            raw_text = String::from_utf8_lossy(&out.stdout).into_owned();
        }
        if !raw_text.lines().any(|line| parse_sshd_line(line).is_some()) {
            for candidate in ["/var/log/auth.log", "/var/log/secure"] {
                if Path::new(candidate).is_file()
                    && let Ok((lines, _)) = read_log_tail(Path::new(candidate), 2000, "").await
                {
                    available = true;
                    if lines.is_empty() {
                        continue;
                    }
                    raw_text = lines.join("\n");
                    break;
                }
            }
        }
        let mut entries: Vec<SshLoginEntry> =
            raw_text.lines().filter_map(parse_sshd_line).collect();
        entries.reverse();
        return (available, entries);
    }

    #[cfg(not(target_os = "linux"))]
    {
        (false, Vec::new())
    }
}

fn filter_ssh_logs(q: &SshLogsQuery, entries: Vec<SshLoginEntry>) -> Vec<SshLoginEntry> {
    let status = q.status.trim();
    let needle = q.search.trim().to_lowercase();
    entries
        .into_iter()
        .filter(|entry| {
            (status.is_empty() || entry.status == status)
                && (needle.is_empty()
                    || [&entry.ip, &entry.user, &entry.location, &entry.method]
                        .iter()
                        .any(|s| s.to_lowercase().contains(&needle)))
        })
        .collect()
}

pub async fn list_ssh_logs(Query(q): Query<SshLogsQuery>, _: AdminUser) -> ApiResult {
    let page = q.page.max(1);
    let page_size = q.page_size.clamp(10, 200);
    let (available, all) = collect_ssh_entries().await;

    let filtered = filter_ssh_logs(&q, all);

    let total = filtered.len();
    let start = (page - 1).saturating_mul(page_size).min(total);
    let end = (start + page_size).min(total);

    ok_value(json!({
        "available": available,
        "platform": std::env::consts::OS,
        "items": filtered[start..end],
        "total": total,
        "page": page,
        "page_size": page_size
    }))
}

fn csv_escape(s: &str) -> String {
    let guard = if s.trim_start().starts_with(['=', '+', '-', '@']) {
        "'"
    } else {
        ""
    };
    format!("\"{guard}{}\"", s.replace('"', "\"\""))
}

pub async fn export_ssh_logs(
    Query(q): Query<SshLogsQuery>,
    _: AdminUser,
) -> Result<Response, ApiError> {
    let (available, all) = collect_ssh_entries().await;
    if !available {
        return Err(ApiError::bad_request("SSH login logs unavailable"));
    }
    let mut csv = String::from("\u{feff}IP,Location,Port,Method,User,Status,Time\r\n");
    for e in filter_ssh_logs(&q, all) {
        csv.push_str(&format!(
            "{},{},{},{},{},{},{}\n",
            csv_escape(&e.ip),
            csv_escape(&e.location),
            csv_escape(&e.port),
            csv_escape(&e.method),
            csv_escape(&e.user),
            csv_escape(&e.status),
            csv_escape(&e.time)
        ));
    }
    let resp = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/csv; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header(
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"armilore-ssh-logs.csv\"",
        )
        .body(axum::body::Body::from(csv))
        .map_err(|e| ApiError::internal(e.to_string()))?;
    Ok(resp)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_openssh_accepted_and_failed_lines() {
        let ok_line = "2026-12-25T21:47:05+08:00 srv sshd[1234]: Accepted publickey for root from 38.181.81.196 port 45696 ssh2";
        let ok = parse_sshd_line(ok_line).expect("accepted");
        assert_eq!(ok.ip, "38.181.81.196");
        assert_eq!(ok.port, "45696");
        assert_eq!(ok.method, "publickey");
        assert_eq!(ok.user, "root");
        assert_eq!(ok.status, "success");

        let fail_line = "2026-12-25T21:47:02+08:00 srv sshd[1235]: Failed password for invalid user admin from 210.90.155.178 port 47806 ssh2";
        let fail = parse_sshd_line(fail_line).expect("failed");
        assert_eq!(fail.ip, "210.90.155.178");
        assert_eq!(fail.port, "47806");
        assert_eq!(fail.method, "password");
        assert_eq!(fail.user, "admin");
        assert_eq!(fail.status, "failed");

        let inv_line = "2026-12-25T22:36:02+08:00 srv sshd[1236]: Invalid user ubuntu from 23.112.163.73 port 51298";
        let inv = parse_sshd_line(inv_line).expect("invalid user");
        assert_eq!(inv.ip, "23.112.163.73");
        assert_eq!(inv.port, "51298");
        assert_eq!(inv.user, "ubuntu");
        assert_eq!(inv.status, "failed");
    }
}
