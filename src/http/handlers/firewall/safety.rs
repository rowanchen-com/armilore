//! A switch must be confirmed over a second request. The deadline belongs to the
//! server so closing the tab or losing the first HTTP response cannot disarm it.
use super::{Host, ToggleFirewallRequest, apply_host_toggle, host_enabled, policy::Policy};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use anyhow::{Context, Result, bail, ensure};
use axum::{Json, extract::State, http::HeaderMap};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;

const KEY: &str = "firewall_pending_toggle";
const WINDOW: i64 = 90;

#[derive(Serialize, Deserialize)]
struct Pending {
    id: String,
    backend: String,
    previous: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    policy: Option<Policy>,
    deadline: i64,
    #[serde(default)]
    retrying: bool,
}

impl Pending {
    fn view(&self) -> Value {
        json!({
            "id":self.id, "backend":self.backend, "enabled":!self.previous,
            "remaining":(self.deadline-Timestamp::now().as_second()).clamp(0,WINDOW),
            "retrying": self.retrying
        })
    }
}

fn read(state: &AppState) -> Result<Option<Pending>> {
    let Some(raw) = state.db.get_setting(KEY)? else {
        return Ok(None);
    };
    let record: Pending = serde_json::from_str(&raw)?;
    ensure!(
        matches!(record.backend.as_str(), "ufw" | "firewalld" | "iptables")
            && (record.backend == "iptables") == record.policy.is_some()
            && record.deadline > 0,
        "invalid pending firewall switch"
    );
    Ok(Some(record))
}

// All callers that modify this record hold the same firewall resource lock.
fn clear(state: &AppState, record: &Pending) -> Result<()> {
    state.db.with_conn(|conn| {
        let rows = conn.execute(
            "DELETE FROM settings WHERE key=?1 AND value=?2",
            rusqlite::params![KEY, serde_json::to_string(record)?],
        )?;
        ensure!(rows == 1, "pending firewall switch changed");
        Ok(())
    })
}

pub(super) fn ensure_idle(state: &AppState) -> Result<()> {
    ensure!(
        read(state)?.is_none(),
        "confirm or revert the pending firewall switch first"
    );
    Ok(())
}

async fn undo(state: &AppState, record: &Pending) -> Result<()> {
    if let Some(policy) = &record.policy {
        policy.apply(record.previous).await?;
    } else if host_enabled(&record.backend).await? != record.previous {
        if record.previous {
            let host = Host::detect().await;
            ensure!(
                !host.enabled || matches!(host.manager, "iptables" | "nft"),
                "another firewall is active; refusing to start a second manager"
            );
        }
        apply_host_toggle(record.previous, &record.backend).await?;
    }
    clear(state, record)
}

fn save(state: &AppState, record: &Pending) -> Result<()> {
    state.db.set_setting(KEY, &serde_json::to_string(record)?)
}

fn watch(state: AppState, record: &Pending) {
    let id = record.id.clone();
    let delay = (record.deadline - Timestamp::now().as_second()).clamp(0, WINDOW);
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(delay as u64)).await;
        let mut retry = 5;
        loop {
            let _lock = crate::ops::lock_resource("firewall").await;
            let outcome = match read(&state) {
                Ok(Some(mut current)) if current.id == id => {
                    let result = undo(&state, &current).await;
                    if result.is_err() && !current.retrying {
                        current.retrying = true;
                        current.deadline = Timestamp::now().as_second();
                        if let Err(e) = save(&state, &current) {
                            tracing::warn!("cannot record pending firewall recovery: {e}");
                        }
                    }
                    state.db.log_operation(
                        "firewall",
                        "timeout_revert",
                        &current.backend,
                        "system",
                        "",
                        if result.is_ok() { "success" } else { "failed" },
                    );
                    result
                }
                Ok(_) => break,
                Err(e) => Err(e),
            };
            drop(_lock);
            let Err(err) = outcome else { break };
            tracing::error!("could not restore firewall state: {err}; retrying in {retry}s");
            tokio::time::sleep(Duration::from_secs(retry)).await;
            retry = (retry * 2).min(60);
        }
    });
}

pub(crate) fn resume_firewall_switch(state: &AppState) {
    if !state.full_host_access {
        return;
    }
    match read(state) {
        Ok(Some(record)) => watch(state.clone(), &record),
        Err(e) => tracing::error!("cannot read pending firewall switch: {e}"),
        _ => {}
    }
}

pub(super) async fn begin(state: &AppState, req: &ToggleFirewallRequest) -> Result<Value> {
    ensure_idle(state)?;
    let host = Host::detect().await;
    ensure!(
        host.toggle && host.manager == req.backend,
        "firewall manager changed; refresh before switching"
    );
    let previous = host.switch_enabled();
    ensure!(
        previous != req.enabled,
        "firewall state changed; refresh before switching"
    );
    let policy = if host.manager == "iptables" {
        Some(Policy::prepare(state, &host).await?)
    } else {
        ensure!(
            host_enabled(host.manager).await? == previous,
            "firewall state changed; refresh before switching"
        );
        None
    };
    let record = Pending {
        id: uuid::Uuid::new_v4().to_string(),
        backend: req.backend.clone(),
        previous,
        policy,
        deadline: Timestamp::now().as_second() + WINDOW,
        retrying: false,
    };
    save(state, &record)?;
    watch(state.clone(), &record);
    let result = match &record.policy {
        Some(policy) => policy.apply(req.enabled).await,
        None => apply_host_toggle(req.enabled, host.manager).await,
    };
    if let Err(e) = result {
        if let Err(rb) = undo(state, &record).await {
            bail!("{e}; restore pending: {rb}");
        }
        return Err(e);
    }
    Ok(record.view())
}

pub async fn pending(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let record = if state.full_host_access {
        read(&state)?
    } else {
        None
    };
    ok_value(json!({"pending":record.map(|r|r.view())}))
}

#[derive(Deserialize)]
pub struct Decision {
    id: String,
    keep: bool,
}

pub async fn decide(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Decision>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let action = if req.keep { "confirm" } else { "revert" };
    crate::ops::run_audited(
        &state.db,
        "firewall",
        "firewall",
        action,
        "switch",
        &user.username,
        &ip,
        || async {
            ensure!(state.full_host_access, "Linux host access required");
            let record = read(&state)?.context("no pending firewall switch")?;
            ensure!(
                req.id == record.id,
                "firewall switch changed; refresh before retrying"
            );
            if !req.keep {
                return undo(&state, &record).await;
            }
            if let Some(policy) = &record.policy {
                policy.verify(!record.previous).await?;
            } else {
                ensure!(
                    host_enabled(&record.backend).await? != record.previous,
                    "firewall state changed; cannot confirm"
                );
            }
            ensure!(
                !record.retrying && Timestamp::now().as_second() < record.deadline,
                "firewall confirmation expired"
            );
            clear(&state, &record)
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({"kept":req.keep}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::CatalogService;
    use crate::config::{Layout, PanelConfig};
    use crate::db::Database;
    use crate::telemetry::TelemetryService;
    use std::path::PathBuf;
    use std::sync::{Arc, RwLock};

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "armilore-test-{prefix}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn pending_switch_enforces_idle_lock_and_cas_clear() {
        let dir = TempDirGuard::new("fw-safety");
        let layout = Layout::new(&dir.0);
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        let catalog = CatalogService::new(dir.0.join("apps"), dir.0.clone(), db.clone());
        let telemetry = TelemetryService::new(db.clone()).expect("telemetry initialization");
        let state = AppState {
            layout,
            config: Arc::new(RwLock::new(PanelConfig::default())),
            db,
            telemetry,
            catalog,
            dev_mode: true,
            tls_active: false,
            full_host_access: false,
        };

        assert!(ensure_idle(&state).is_ok());

        let record = Pending {
            id: "switch-1".into(),
            backend: "ufw".into(),
            previous: false,
            policy: None,
            deadline: Timestamp::now().as_second() + WINDOW,
            retrying: false,
        };
        save(&state, &record).unwrap();

        // While pending, concurrent mutations MUST be blocked by ensure_idle.
        assert!(ensure_idle(&state).is_err());
        let loaded = read(&state).unwrap().unwrap();
        assert_eq!(loaded.id, "switch-1");
        assert_eq!(loaded.backend, "ufw");

        // Stale CAS clear with mismatched record MUST fail.
        let wrong = Pending {
            id: "other".into(),
            ..loaded
        };
        assert!(clear(&state, &wrong).is_err());

        // Matching record clears cleanly and restores idle state.
        clear(&state, &record).unwrap();
        assert!(ensure_idle(&state).is_ok());
    }
}
