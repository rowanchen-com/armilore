//! Instance-scoped configuration history. Only an administrator can inspect its contents.
use crate::catalog::{InstalledAppConfig, instances::snapshots};
use crate::http::{
    error::{ApiError, ApiResult, ok_json},
    extract::{AdminUser, client_ip},
};
use crate::state::AppState;
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
};
use serde::{Deserialize, Serialize};
use serde_json::json;

pub(super) fn private_json(data: impl Serialize) -> ApiResult {
    let mut response = ok_json(data)?;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    Ok(response)
}

fn busy() -> ApiError {
    ApiError {
        status: StatusCode::CONFLICT,
        message: "application is busy, retry after the current task".into(),
    }
}

// Acquire in the runner's order so that a review sees one package and one
// deployment, even while another request is refreshing the catalog.
struct Installation {
    target: InstalledAppConfig,
    _docker: tokio::sync::OwnedMutexGuard<()>,
    _checkout: crate::catalog::CheckoutRead,
    _app: tokio::sync::OwnedMutexGuard<()>,
}

async fn acquire(state: &AppState, id: i64) -> Result<Installation, ApiError> {
    let target = snapshots::config(state, id).map_err(|e| ApiError::bad_request(e.to_string()))?;
    let app = crate::ops::try_lock_resource(&format!("app:{}", target.id)).ok_or_else(busy)?;
    let checkout = crate::catalog::checkout_lock().read().await;
    let docker = crate::ops::try_lock_resource("docker").ok_or_else(busy)?;
    Ok(Installation {
        target,
        _app: app,
        _checkout: checkout,
        _docker: docker,
    })
}

async fn access<T: Serialize + Send + 'static>(
    state: AppState,
    id: i64,
    audit: Option<(&'static str, String, String)>,
    operation: impl FnOnce(&AppState, &InstalledAppConfig) -> anyhow::Result<T> + Send + 'static,
) -> ApiResult {
    super::super::finish_change(async move {
        let locked = acquire(&state, id).await?;
        let target = locked.target;
        let copy = state.clone();
        let result = tokio::task::spawn_blocking(move || {
            let cfg = snapshots::config(&copy, id)?;
            anyhow::ensure!(
                cfg.id == target.id && cfg.installed_at == target.installed_at,
                "application was replaced"
            );
            operation(&copy, &cfg)
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
        if let Some((action, actor, ip)) = audit {
            state.db.log_operation(
                "app",
                action,
                &target.instance_name,
                &actor,
                &ip,
                if result.is_ok() { "success" } else { "failed" },
            );
        }
        private_json(result.map_err(|e| ApiError::bad_request(e.to_string()))?)
    })
    .await
}

pub async fn project_backup(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let plan = {
        let _locked = acquire(&state, id).await?;
        crate::catalog::project_backup::independent(&state, id)
            .await
            .map_err(|error| ApiError::bad_request(error.to_string()))?
    };
    private_json(
        plan.preview(&state)
            .await
            .map_err(|error| ApiError::bad_request(error.to_string()))?,
    )
}

pub async fn upgrade_backup(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    // Only identity and mount inspection need the deployment locks. A large
    // directory walk must not block unrelated Docker operations in the UI.
    let plan = {
        let _locked = acquire(&state, id).await?;
        crate::catalog::project_backup::review(&state, id)
            .await
            .map_err(|e| ApiError::bad_request(e.to_string()))?
    };
    private_json(
        plan.preview(&state)
            .await
            .map_err(|e| ApiError::bad_request(e.to_string()))?,
    )
}

pub async fn rebuild(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let _locked = acquire(&state, id).await?;
    private_json(
        crate::catalog::rebuild::review(&state, id)
            .await
            .map_err(|e| ApiError::bad_request(e.to_string()))?,
    )
}

pub async fn rollback(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let _locked = acquire(&state, id).await?;
    let target = crate::catalog::rollback::review(&state, id)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    private_json(json!({"target":target}))
}

#[derive(Deserialize)]
pub struct SnapshotQuery {
    #[serde(default)]
    kind: snapshots::Kind,
}

pub async fn list(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    Query(query): Query<SnapshotQuery>,
    _: AdminUser,
) -> ApiResult {
    access(state, id, None, move |state, cfg| {
        snapshots::list_kind(state, cfg, query.kind)
    })
    .await
}

pub async fn create(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    Query(query): Query<SnapshotQuery>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    access(
        state,
        id,
        Some(("snapshot_create", user.username, client_ip(&headers))),
        move |state, cfg| {
            snapshots::create(state, cfg, query.kind)?;
            Ok(json!({"saved":true}))
        },
    )
    .await
}

pub async fn preview(
    State(state): State<AppState>,
    Path((_entrance, id, name)): Path<(String, i64, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    access(
        state,
        id,
        Some(("snapshot_preview", user.username, client_ip(&headers))),
        move |state, cfg| snapshots::inspect(state, cfg, &name),
    )
    .await
}

#[derive(Deserialize)]
pub struct ArchiveRequest {
    revision: String,
}

pub async fn inventory(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let history = tokio::task::spawn_blocking(move || snapshots::library::inventory(&state))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))??;
    private_json(history)
}

pub async fn archive(
    State(state): State<AppState>,
    Path((_entrance, package, id, name)): Path<(String, String, i64, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    method: axum::http::Method,
    Query(query): Query<ArchiveRequest>,
) -> ApiResult {
    let remove = method == axum::http::Method::DELETE;
    if !crate::catalog::valid_app_id(&package) || id <= 0 {
        return Err(ApiError::bad_request(
            "invalid configuration history target",
        ));
    }
    super::super::finish_change(async move {
        let _app = crate::ops::try_lock_resource(&format!("app:{package}")).ok_or_else(busy)?;
        let copy = state.clone();
        let file = format!("armilore-config-{id}-{name}.json.gz");
        let result = tokio::task::spawn_blocking(move || {
            if remove {
                snapshots::library::remove(&copy, id, &package, &name, &query.revision)
                    .map(|()| None)
            } else {
                snapshots::library::export(&copy, id, &package, &name, &query.revision).map(Some)
            }
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
        state.db.log_operation(
            "app",
            if remove {
                "snapshot_delete"
            } else {
                "snapshot_export"
            },
            &file,
            &user.username,
            &client_ip(&headers),
            if result.is_ok() { "success" } else { "failed" },
        );
        let Some(bytes) = result.map_err(|e| ApiError::bad_request(e.to_string()))? else {
            return private_json(json!({"deleted":true}));
        };
        axum::http::Response::builder()
            .header(header::CONTENT_TYPE, "application/gzip")
            .header(
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{file}\""),
            )
            .header(header::CACHE_CONTROL, "private, no-store")
            .header(header::CONTENT_LENGTH, bytes.len())
            .body(axum::body::Body::from(bytes))
            .map_err(|e| ApiError::internal(e.to_string()))
    })
    .await
}
