//! Account operations on a saved SQL connection.
use crate::databases::target::ProfileTargetRequest;
use crate::databases::{
    ProfileCreds,
    accounts::{AccountChange, Identity},
};
use crate::http::error::{ApiError, ApiResult, ok_json};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::{Json, extract::State, http::HeaderMap};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request<T> {
    target: ProfileTargetRequest,
    created_at: i64,
    account: Identity,
    operation: T,
}

impl<T> Request<T> {
    fn load(&self, state: &AppState) -> anyhow::Result<ProfileCreds> {
        let p = self.target.load(state)?;
        anyhow::ensure!(
            p.created_at == self.created_at
                && matches!(p.connection.engine.as_str(), "mysql" | "postgres"),
            "SQL connection changed, refresh before continuing"
        );
        Ok(p)
    }
}

fn failure(e: anyhow::Error) -> ApiError {
    ApiError::bad_request(e.to_string())
}

pub async fn access(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<Request<String>>,
) -> ApiResult {
    let p = req.load(&state).map_err(failure)?;
    ok_json(
        req.account
            .access(&state.db, &p, &req.operation)
            .await
            .map_err(failure)?,
    )
}

pub async fn change(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Request<AccountChange>>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let label = req.account.label();
        let mut target = format!("{} / {label}", req.target.profile);
        if let Some(db) = req.operation.database() {
            target.push_str(&format!(" / {db}"));
        }
        if target.len() > 1024 || target.chars().any(char::is_control) {
            return Err(ApiError::bad_request("invalid account target"));
        }
        let audit = crate::ops::Audit {
            scope: "database",
            action: req.operation.audit_action(),
            target: &target,
            actor: &user.username,
            ip: &client_ip(&headers),
        };
        crate::ops::run_audited(&state.db, "database", audit, || async {
            let p = req.load(&state)?;
            req.operation.apply(&state.db, &p, &req.account).await
        })
        .await
        .map_err(failure)?;
        ok_json(true)
    })
    .await
}
