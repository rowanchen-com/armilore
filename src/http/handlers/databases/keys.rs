//! Only saved, unchanged profiles can be used for keyspace operations.
use crate::databases::target::ProfileTargetRequest;
use crate::databases::{ProfileCreds, redis};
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
    db: u16,
    server_id: Option<String>,
    operation: T,
}

impl<T> Request<T> {
    fn credentials(&self, state: &AppState) -> anyhow::Result<ProfileCreds> {
        let p = self.target.load(state)?;
        anyhow::ensure!(
            p.connection.engine == "redis" && p.created_at == self.created_at,
            "Redis profile changed, refresh before continuing"
        );
        Ok(p)
    }
}

fn failure(err: anyhow::Error) -> ApiError {
    ApiError::bad_request(err.to_string())
}

pub async fn scan(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<Request<redis::Scan>>,
) -> ApiResult {
    let p = req.credentials(&state).map_err(failure)?;
    ok_json(
        redis::bounded(redis::scan(&p, req.db, req.operation))
            .await
            .map_err(failure)?,
    )
}

pub async fn read(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<Request<String>>,
) -> ApiResult {
    let p = req.credentials(&state).map_err(failure)?;
    let value = redis::bounded(redis::read(
        &p,
        req.db,
        req.server_id.as_deref(),
        &req.operation,
    ))
    .await
    .map_err(failure)?;
    let mut response = ok_json(value)?;
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

pub async fn change(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Request<redis::Change>>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let profile = req.target.profile.clone();
        let audit = crate::ops::Audit {
            scope: "database",
            action: req.operation.audit_action(),
            target: &format!("{profile}/DB{}", req.db),
            actor: &user.username,
            ip: &client_ip(&headers),
        };
        crate::ops::run_audited(&state.db, "database", audit, || async {
            let p = req.credentials(&state)?;
            redis::bounded(redis::change(
                &p,
                &profile,
                req.db,
                req.server_id.as_deref(),
                req.operation,
            ))
            .await
        })
        .await
        .map_err(failure)?;
        ok_json(true)
    })
    .await
}
