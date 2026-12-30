//! A browser archive stays private until Docker has loaded it. A failed job
//! keeps its immutable chunks for an explicitly confirmed retry.
use super::super::{
    files::blocking,
    inputs::{self, PlanQuery},
};
use crate::{
    auth::{Principal, sha256_hex},
    db::Database,
    docker::{self, Action},
    files::resumable::{self, PrivateUpload, StagedInput},
    http::{
        error::{ApiError, ApiResult, ok_value},
        extract::AdminUser,
    },
    ops,
    state::AppState,
    tasks::{self, Control, UploadReceipt},
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use serde::Deserialize;
use serde_json::json;

const ACTION: &str = "image.load";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Archive {
    name: String,
    bytes: u64,
    #[serde(default)]
    confirm: String,
    retry_of: Option<i64>,
    #[serde(default)]
    sha256: String,
}

impl Archive {
    fn binding(&self, user: &Principal) -> Result<String, ApiError> {
        if self.bytes == 0
            || self.name.trim().is_empty()
            || self.name.len() > 255
            || self.name.contains(['/', '\\'])
            || self.name.chars().any(char::is_control)
        {
            return Err(ApiError::bad_request(
                "select a nonempty Docker image archive",
            ));
        }
        Ok(sha256_hex(serde_json::to_vec(&json!([
            ACTION,
            user.id,
            user.username,
            self.name,
            self.bytes
        ]))?))
    }
    fn confirmed(&self, user: &Principal) -> Result<String, ApiError> {
        if self.confirm != ACTION {
            return Err(ApiError::bad_request("confirm the image import"));
        }
        if !self.sha256.is_empty() && !docker::hex_id(&self.sha256) {
            return Err(ApiError::bad_request("invalid SHA-256"));
        }
        self.binding(user)
    }
}

pub async fn plan(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Query(query): Query<PlanQuery>,
    Json(req): Json<Archive>,
) -> ApiResult {
    let binding = req.binding(&user)?;
    if let Some(id) = query.previous {
        let receipt = UploadReceipt::new(ACTION, &binding, &id)
            .map_err(|err| ApiError::bad_request(err.to_string()))?;
        let _lock = ops::lock_resource(&resumable::lock_key(&id)).await;
        if let Some(task) = inputs::accepted(&state, &receipt).await? {
            return ok_value(json!({"task_id":task.id,"replayed":true}));
        }
    }
    blocking(move || {
        let mut data = inputs::plan(&state, &user, &binding, json!({}))?;
        if let Some(id) = data["pending"]["id"].as_str()
            && let Some(last) = UploadReceipt::new(ACTION, &binding, id)?.latest(&state.db)?
        {
            if matches!(last.status.as_str(), "failed" | "cancelled" | "interrupted") {
                data["retry_of"] = json!(last.id);
            } else {
                return Ok(json!({"task_id":last.id,"replayed":true}));
            }
        }
        Ok(data)
    })
    .await
}

pub async fn begin(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Json(req): Json<Archive>,
) -> ApiResult {
    let binding = req.confirmed(&user)?;
    inputs::begin(state, user, binding, req.name, req.bytes).await
}

pub async fn finish(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Path((_, id)): Path<(String, String)>,
    headers: HeaderMap,
    Json(req): Json<Archive>,
) -> ApiResult {
    let binding = req.confirmed(&user)?;
    let receipt = UploadReceipt::new(ACTION, &binding, &id)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let lock = ops::lock_resource(&resumable::lock_key(&id)).await;
    tokio::task::spawn_blocking(move || {
        let _lock = lock;
        // Never run Docker twice after a lost response, including when a
        // previously requested retry has itself already finished.
        if let Some(last) = receipt.latest(&state.db)? {
            if req.retry_of != Some(last.id)
                || !matches!(last.status.as_str(), "failed" | "cancelled" | "interrupted")
            {
                return ok_value(json!({"task_id":last.id,"replayed":true}));
            }
        } else if req.retry_of.is_some() {
            return Err(ApiError::bad_request(
                "task history changed; review the archive again",
            ));
        }
        let session = inputs::load(&state, &user, &id).map_err(super::super::files::file_error)?;
        let input = session
            .open(&binding)
            .map_err(super::super::files::file_error)?;
        let handoff = Handoff {
            id,
            receipt,
            input,
            session,
            expected: req.sha256,
        };
        super::enqueue(
            state,
            user.username,
            headers,
            Action::uploaded_archive(req.name),
            Some(handoff),
        )
    })
    .await
    .map_err(anyhow::Error::from)?
}

pub(super) struct Handoff {
    id: String,
    input: StagedInput,
    expected: String,
    session: PrivateUpload,
    pub(super) receipt: UploadReceipt,
}

impl Handoff {
    pub(super) async fn run(self, db: &Database, task: i64) -> anyhow::Result<String> {
        let mut control = Control::register(task)?;
        let progress = db.clone();
        let whole_file = !self.expected.is_empty();
        let stage = if whole_file { "verify" } else { "chunks" };
        let (file, sha256) = tokio::task::spawn_blocking(move || {
            self.input.verify(
                whole_file,
                || {
                    if tasks::flags(task).1 {
                        return Err(tasks::Cancelled.into());
                    }
                    Ok(())
                },
                |bytes, total| {
                    docker::record_progress(
                        &progress,
                        task,
                        format!("[{stage}] {bytes} / {total} B"),
                    )
                },
            )
        })
        .await??;
        if control.close().is_some() {
            return Err(tasks::Cancelled.into());
        }
        let publish = |s| docker::record_progress(db, task, s);
        let output = docker::load_verified(file, sha256, &self.expected, &publish).await?;
        let lock = ops::lock_resource(&resumable::lock_key(&self.id)).await;
        // Cleanup failures are retried by the sweeper and cannot turn a
        // successful import into a second Docker invocation.
        let cleanup = tokio::task::spawn_blocking(move || {
            let _lock = lock;
            self.session.discard()
        })
        .await;
        match cleanup {
            Ok(Ok(_)) => (),
            Ok(Err(err)) => tracing::warn!("image import #{task} cleanup failed: {err}"),
            Err(err) => tracing::warn!("image import #{task} cleanup worker: {err}"),
        }
        Ok(output)
    }
}
