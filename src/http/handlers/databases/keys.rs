//! Bind key operations to a saved profile or a verified Redis installation.
use crate::databases::target::{self, ProfileTargetRequest};
use crate::databases::{ProfileCreds, redis};
use crate::http::error::{ApiError, ApiResult, ok_json};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::{Json, extract::State, http::HeaderMap};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(untagged)]
pub enum RedisTarget {
    Instance {
        instance: i64,
        installed_at: Option<i64>,
    },
    Profile(ProfileTargetRequest),
}

impl RedisTarget {
    pub(super) fn load(
        &self,
        state: &AppState,
        created_at: Option<i64>,
    ) -> anyhow::Result<(String, ProfileCreds)> {
        let (name, p) = match self {
            Self::Instance {
                instance,
                installed_at,
            } => {
                let package = target::instance_id(state, *instance)?;
                let pkg = target::instance_package(state, &package, *instance)?;
                let (name, p) = target::redis_instance(state, *instance, &pkg)?;
                anyhow::ensure!(
                    created_at.is_some() || installed_at.is_some(),
                    "refresh the Redis instance"
                );
                anyhow::ensure!(
                    installed_at.is_none_or(|t| t == p.created_at),
                    "Redis instance changed"
                );
                (name, p)
            }
            Self::Profile(target) => (target.profile.clone(), target.load(state)?),
        };
        anyhow::ensure!(
            p.connection.engine == "redis" && created_at.is_none_or(|t| t == p.created_at),
            "Redis connection changed, refresh before continuing"
        );
        Ok((name, p))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request<T> {
    target: RedisTarget,
    created_at: i64,
    db: u16,
    server_id: Option<String>,
    operation: T,
}

use super::failure;

pub async fn scan(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<Request<redis::Scan>>,
) -> ApiResult {
    let (_, p) = req
        .target
        .load(&state, Some(req.created_at))
        .map_err(failure)?;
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
    let (_, p) = req
        .target
        .load(&state, Some(req.created_at))
        .map_err(failure)?;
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
        let mut _app = None;
        let label = match &req.target {
            RedisTarget::Instance { instance, .. } => {
                let package = super::instance_id(&state, *instance)?;
                _app = Some(
                    crate::ops::try_lock_resource(&format!("app:{package}"))
                        .ok_or_else(|| ApiError::conflict("Redis application is busy"))?,
                );
                format!("{package} #{instance}")
            }
            RedisTarget::Profile(target) => target.profile.clone(),
        };
        let audit = crate::ops::Audit {
            scope: "database",
            action: req.operation.audit_action(),
            target: &format!("{label}/DB{}", req.db),
            actor: &user.username,
            ip: &client_ip(&headers),
        };
        crate::ops::run_audited(&state.db, "database", audit, || async {
            let (profile, p) = req.target.load(&state, Some(req.created_at))?;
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
