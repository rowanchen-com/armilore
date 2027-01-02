use super::records::queue;
use crate::{
    backups::{
        import::{Import, Input, Selection, copy},
        jobs::Job,
    },
    files::resumable,
    http::{
        error::{ApiError, ApiResult, ok_json},
        extract::{AdminUser, client_ip},
        handlers::{
            files::blocking,
            inputs::{self, PlanQuery, accepted},
        },
    },
    ops,
    state::AppState,
    tasks::UploadReceipt,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use serde_json::json;

const ACTION: &str = "backup.sql_import";

pub async fn app(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Query(selection): Query<crate::backups::app_import::Selection>,
    headers: HeaderMap,
    body: axum::body::Body,
) -> ApiResult {
    let ip = client_ip(&headers);
    let target = selection.install_id.to_string();
    let upload = selection.receive(&state, body).await.map_err(|error| {
        state.db.log_operation(
            "backup",
            "backup.import_app",
            &target,
            &user.username,
            &ip,
            "failed",
        );
        bad_input(error)
    })?;
    queue(Job::ImportApp(Box::new(upload)), state, user.username, ip).await
}

pub async fn copy_plan(
    State(state): State<AppState>,
    _: AdminUser,
    Json(selection): Json<copy::Selection>,
) -> ApiResult {
    let review = selection
        .review(&state)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_json(review)
}

pub async fn copy_database(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(request): Json<copy::Request>,
) -> ApiResult {
    queue(
        Job::CopyDatabase(Box::new(request)),
        state,
        user.username,
        client_ip(&headers),
    )
    .await
}

pub async fn plan(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Query(query): Query<PlanQuery>,
    Json(selection): Json<Selection>,
) -> ApiResult {
    // Reopening the dialog after a disconnect must be read-only. Check the
    // original receipt before attempting to pin a database the job may hold.
    if let Some(id) = query.previous {
        let (binding, _, _) = selection.upload_spec(&user).map_err(bad_input)?;
        let receipt = UploadReceipt::new(ACTION, &binding, &id).map_err(bad_input)?;
        let _lock = ops::lock_resource(&resumable::lock_key(&id)).await;
        if let Some(task) = accepted(&state, &receipt).await? {
            return ok_json(json!({"task_id":task.id,"replayed":true}));
        }
    }
    let review = selection
        .review(&state)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if matches!(&selection.input, Input::Server { .. }) {
        return ok_json(review);
    }
    let (binding, _, _) = selection.upload_spec(&user).map_err(bad_input)?;
    blocking(move || inputs::plan(&state, &user, &binding, serde_json::to_value(review)?)).await
}

pub async fn server(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(request): Json<Import>,
) -> ApiResult {
    if !matches!(&request.selection.input, Input::Server { .. }) {
        return Err(ApiError::bad_request("select a SQL file on the server"));
    }
    queue(
        Job::ImportSql(Box::new(request)),
        state,
        user.username,
        client_ip(&headers),
    )
    .await
}

fn bad_input(e: anyhow::Error) -> ApiError {
    ApiError::bad_request(e.to_string())
}

async fn check_review(state: &AppState, request: &Import) -> Result<(), ApiError> {
    if !request.review_matches(state).await.map_err(bad_input)? {
        return Err(ApiError {
            status: StatusCode::CONFLICT,
            message: "database or input changed, review again".into(),
        });
    }
    Ok(())
}

pub async fn upload(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Json(request): Json<Import>,
) -> ApiResult {
    request.label().map_err(bad_input)?;
    let (binding, name, size) = request.selection.upload_spec(&user).map_err(bad_input)?;
    check_review(&state, &request).await?;
    inputs::begin(state, user, binding, name, size).await
}

pub async fn finish(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(request): Json<Import>,
) -> ApiResult {
    request.label().map_err(bad_input)?;
    let (binding, _, _) = request.selection.upload_spec(&user).map_err(bad_input)?;
    let receipt = UploadReceipt::new(ACTION, &binding, &id).map_err(bad_input)?;
    let lock = ops::lock_resource(&resumable::lock_key(&id)).await;
    // Check acceptance before reviewing a database the job may have changed.
    if let Some(task) = accepted(&state, &receipt).await? {
        return ok_json(json!({"task_id":task.id,"replayed":true}));
    }
    check_review(&state, &request).await?;
    let ip = client_ip(&headers);
    blocking(move || {
        // Dropping the HTTP future must not release the lock mid-transaction.
        let _lock = lock;
        let upload = inputs::load(&state, &user, &id)?;
        let request = request.with_upload(upload.open(&binding)?, receipt);
        let task = Job::ImportSql(Box::new(request)).submit(state, user.username, ip)?;
        // The worker owns the open Linux descriptor. Only remove the staging
        // name once the task and its receipt have committed together.
        if let Err(err) = upload.discard() {
            tracing::warn!("SQL import #{task} staging cleanup failed: {err}");
        }
        Ok(json!({"task_id":task}))
    })
    .await
}
