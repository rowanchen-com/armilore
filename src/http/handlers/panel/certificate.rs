//! Only the public fingerprint and validity are exposed. Library selections
//! are resolved on the server, including subsequent ACME rotations.
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use crate::tls::{
    panel::{Prepared, current_pair},
    site_certificate,
};
use axum::{Json, extract::State, http::HeaderMap};
use jiff::Timestamp;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::json;

pub async fn current(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let (mode, binding, pair) = {
        let cfg = state
            .config
            .read()
            .map_err(|_| ApiError::internal("config lock"))?;
        let binding = state.db.with_conn(|c| Ok(c.query_row(
            "SELECT id,name,fingerprint FROM certificates WHERE bound_panel=1 LIMIT 1", [],
            |r| Ok(json!({"id":r.get::<_,i64>(0)?, "name":r.get::<_,String>(1)?, "fingerprint":r.get::<_,String>(2)?})),
        ).optional()?))?;
        (
            cfg.cert_mode.clone(),
            binding,
            current_pair(&state.layout, &[]),
        )
    };
    let (fingerprint, dates) = match pair {
        Ok((cert, fp)) => (Some(fp), site_certificate(&cert).ok()),
        Err(_) => (None, None),
    };
    ok_value(json!({
        "mode": mode, "binding": binding, "tls_active": state.panel_tls.is_some(),
        "fingerprint": fingerprint, "not_before": dates.as_ref().map(|d| d.not_before),
        "not_after": dates.map(|d| d.not_after), "server_time": Timestamp::now().as_second(),
    }))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Action {
    RegenerateSelfSigned {
        #[serde(default)]
        hosts: Vec<String>,
    },
    Upload {
        cert_pem: String,
        key_pem: String,
    },
    Bind {
        certificate_id: i64,
        fingerprint: String,
    },
}

#[derive(Deserialize)]
pub struct Request {
    #[serde(flatten)]
    action: Action,
    current_fingerprint: Option<String>,
}

pub async fn manage(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Request>,
) -> ApiResult {
    let _guard = super::lock_access_change(&state)?;
    if let Some(expected) = req.current_fingerprint {
        let current = current_pair(&state.layout, &[])
            .map(|(_, fp)| fp)
            .unwrap_or_default();
        if current != expected {
            return Err(ApiError::conflict(
                "panel certificate changed, refresh before replacing it",
            ));
        }
    }
    let (operation, result) = match req.action {
        Action::RegenerateSelfSigned { hosts } => {
            ("cert_regenerate", Prepared::generate(&state, hosts).await)
        }
        Action::Upload { cert_pem, key_pem } => (
            "cert_upload",
            Prepared::upload(&state, cert_pem, key_pem).await,
        ),
        Action::Bind {
            certificate_id,
            fingerprint,
        } => (
            "cert_bind",
            Prepared::library(&state, certificate_id, Some(&fingerprint)).await,
        ),
    };
    let result = result
        .map_err(|e| ApiError::bad_request(e.to_string()))
        .and_then(|prepared| {
            prepared.install(&state)?;
            Ok(prepared)
        });
    state.db.log_operation(
        "panel",
        operation,
        result
            .as_ref()
            .map(|p| p.pair.leaf.fingerprint.as_str())
            .unwrap_or("panel"),
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    );
    let prepared = result?;
    ok_value(json!({
        "mode":prepared.mode, "uploaded":prepared.mode=="custom",
        "fingerprint":prepared.pair.leaf.fingerprint,"not_after":prepared.pair.leaf.not_after,"sans":prepared.pair.leaf.domains,
        "applied":state.panel_tls.is_some(),"restart_required":false,
    }))
}
