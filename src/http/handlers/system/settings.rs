use crate::host::{checked_host, run_host, timezone as zones, tuning};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use anyhow::{Result, bail, ensure};
use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;
use std::time::Duration;

pub async fn timezones(_: AdminUser) -> ApiResult {
    let (names, host) = tokio::task::spawn_blocking(move || {
        let host = zones::current();
        let names = zones::names();
        let host = names.binary_search(&host).ok().map(|_| host);
        (names, host)
    })
    .await
    .map_err(anyhow::Error::from)?;
    ok_value(json!({ "names": names, "host": host }))
}

pub async fn sync_host_time(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let ip = client_ip(&headers);
        crate::ops::run_audited(
            &state.db,
            "system",
            crate::ops::Audit {
                scope: "system",
                action: "sync_time",
                target: "host",
                actor: &user.username,
                ip: &ip,
            },
            sync_network_clock,
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({"unix": jiff::Timestamp::now().as_second(), "timezone":zones::current()}))
    })
    .await
}

// Let the host clock service operate on absolute time, independent of the panel timezone.
async fn sync_network_clock() -> Result<()> {
    if matches!(run_host("chronyc", &["tracking"]).await, Ok((true, _))) {
        checked_host("chronyc", &["makestep"]).await?;
        checked_host("chronyc", &["waitsync", "8", "0.5", "0", "1"]).await?;
        return Ok(());
    }
    let (ok, enabled) = run_host("timedatectl", &["show", "--property=NTP", "--value"]).await?;
    ensure!(ok, "timedatectl: {enabled}");
    if enabled.trim() != "yes" {
        checked_host("timedatectl", &["set-ntp", "true"]).await?;
    }
    for _ in 0..10 {
        let (ok, out) = run_host(
            "timedatectl",
            &["show", "--property=NTPSynchronized", "--value"],
        )
        .await?;
        ensure!(ok, "timedatectl: {out}");
        if out.trim() == "yes" {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    bail!("NTP is enabled but synchronization has not been confirmed. Check the host time service.")
}

pub async fn get_host_toolbox(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let snap = state.telemetry.snapshot();
    let mut dns_servers = Vec::new();
    let sysctl_vals = tuning::current();
    if let Ok(resolv) = crate::ops::reader::system_text("/etc/resolv.conf") {
        for line in resolv.lines() {
            if let Some(ns) = line.trim().strip_prefix("nameserver ") {
                dns_servers.push(ns.trim().to_string());
            }
        }
    }
    let timezone = zones::current();
    let hostname = tuning::hostname().unwrap_or_else(|_| snap.host.hostname.clone());
    ok_value(json!({
        "hostname": hostname,
        "timezone": timezone,
        "dns": dns_servers,
        "swap_total": snap.swap.total,
        "swap_used": snap.swap.used,
        "sysctl": sysctl_vals
    }))
}

#[derive(Deserialize)]
pub struct SaveHostRequest {
    #[serde(default)]
    hostname: Option<String>,
    #[serde(default)]
    timezone: Option<String>,
    #[serde(default)]
    sysctl: BTreeMap<String, String>,
}

pub async fn save_host_toolbox(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveHostRequest>,
) -> ApiResult {
    let ip = client_ip(&headers);
    crate::http::handlers::finish_change(async move {
        crate::ops::run_audited(
            &state.db,
            "system",
            crate::ops::Audit {
                scope: "system",
                action: "save",
                target: if req.sysctl.is_empty() {
                    "host_toolbox"
                } else {
                    "sysctl"
                },
                actor: &user.username,
                ip: &ip,
            },
            || {
                tuning::apply(
                    &state,
                    req.hostname.as_deref(),
                    req.timezone.as_deref(),
                    &req.sysctl,
                )
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({ "saved": true }))
    })
    .await
}
