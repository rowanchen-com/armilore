//! Diagnostics for a saved SQL profile or a container installation.
use crate::databases::target::Target;
use crate::{
    databases::diagnostics::{Disconnect, Inspection},
    http::{
        error::{ApiError, ApiResult, ok_json, ok_value},
        extract::{AdminUser, client_ip},
    },
    state::AppState,
};
use axum::{Json, extract::State, http::HeaderMap};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Request {
    target: Target,
    inspection: Inspection,
}

pub async fn inspect(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<Request>,
) -> ApiResult {
    let _guard = if matches!(&req.target, Target::Instance(_)) {
        Some(crate::catalog::checkout_lock().read().await)
    } else {
        None
    };
    let source = req
        .target
        .resolve(&state)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let report = req
        .inspection
        .run(source)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(report)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DisconnectRequest {
    target: Target,
    session: Disconnect,
}

pub async fn disconnect(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<DisconnectRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        // Same lock order as container lifecycle actions. Do not wait for a restart
        // and then reuse an old session ID against a freshly started instance.
        let mut _app = None;
        let mut _catalog = None;
        let label = match &req.target {
            Target::Profile(target) => {
                if target.profile.len() > 128 || target.profile.chars().any(char::is_control) {
                    return Err(ApiError::bad_request("invalid profile"));
                }
                target.profile.clone()
            }
            Target::Instance(id) => {
                let package = super::instance_id(&state, *id)?;
                _app = Some(
                    crate::ops::try_lock_resource(&format!("app:{package}"))
                        .ok_or_else(|| ApiError::bad_request("application is busy"))?,
                );
                _catalog = Some(crate::catalog::checkout_lock().read().await);
                format!("{package} #{id}")
            }
        };
        let audit = crate::ops::Audit {
            scope: "database",
            action: "sql.disconnect",
            target: &format!("{label} / #{}", req.session.id),
            actor: &user.username,
            ip: &client_ip(&headers),
        };
        crate::ops::run_audited(&state.db, "database", audit, || async {
            let source = req.target.resolve(&state)?;
            req.session.apply(&source).await
        })
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_json(true)
    })
    .await
}
