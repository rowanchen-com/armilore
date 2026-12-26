//! File manager endpoints: list, read text, edit (mkdir/create/save/rename/copy/move/
//! chmod/compress/extract/delete/restore), binary upload, and streaming download.

use crate::files::{self, EditRequest};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::body::{Body, Bytes};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue, Response, StatusCode, header};
use futures_util::stream;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::AsyncReadExt;

#[derive(Deserialize)]
pub struct FileListQuery {
    #[serde(default)]
    path: String,
}

#[derive(Deserialize)]
pub struct UploadQuery {
    #[serde(default)]
    dir: String,
    name: String,
    #[serde(default)]
    overwrite: bool,
}

async fn blocking<F>(func: F) -> ApiResult
where
    F: FnOnce() -> anyhow::Result<Value> + Send + 'static,
{
    let value = tokio::task::spawn_blocking(func)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(value)
}

pub async fn list_files(
    State(state): State<AppState>,
    Query(q): Query<FileListQuery>,
    _: AdminUser,
) -> ApiResult {
    blocking(move || files::list(&state, &q.path)).await
}

pub async fn read_file_content(
    State(state): State<AppState>,
    Query(q): Query<FileListQuery>,
    _: AdminUser,
) -> ApiResult {
    blocking(move || files::read(&state, &q.path)).await
}

pub async fn recovery(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    blocking(move || files::recovery_entries(&state)).await
}

/// Streams a regular workspace file as an attachment without buffering the whole file in RAM.
pub async fn download_file(
    State(state): State<AppState>,
    Query(q): Query<FileListQuery>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> Result<Response<Body>, ApiError> {
    let state_copy = state.clone();
    let path_str = q.path.clone();
    let (resolved, name, size) =
        tokio::task::spawn_blocking(move || files::resolve_download(&state_copy, &path_str))
            .await
            .map_err(|e| ApiError::internal(e.to_string()))?
            .map_err(|e| ApiError::bad_request(e.to_string()))?;

    let file = tokio::fs::File::open(&resolved)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;

    state.db.log_operation(
        "files",
        "download",
        &q.path,
        &user.username,
        &client_ip(&headers),
        "success",
    );

    let safe_name: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let mime = mime_guess::from_path(&resolved).first_or_octet_stream();

    let chunk_stream = stream::try_unfold(file, |mut f| async move {
        let mut buf = vec![0u8; 64 * 1024];
        let n = f.read(&mut buf).await?;
        if n == 0 {
            Ok::<_, std::io::Error>(None)
        } else {
            buf.truncate(n);
            Ok(Some((Bytes::from(buf), f)))
        }
    });

    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_str(mime.as_ref())
                .unwrap_or(HeaderValue::from_static("application/octet-stream")),
        )
        .header(header::CONTENT_LENGTH, size)
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{safe_name}\""),
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Body::from_stream(chunk_stream))
        .unwrap())
}

/// Binary file upload (`POST /files/upload?dir=...&name=...&overwrite=true`).
pub async fn upload_file(
    State(state): State<AppState>,
    Query(q): Query<UploadQuery>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let ip = client_ip(&headers);
    let target_label = format!("{}/{}", q.dir.trim_end_matches(['/', '\\']), q.name);
    let result = tokio::task::spawn_blocking(move || {
        let res = files::upload(&state, &q.dir, &q.name, &body, q.overwrite);
        state.db.log_operation(
            "files",
            "upload",
            &target_label,
            &user.username,
            &ip,
            if res.is_ok() { "success" } else { "failed" },
        );
        res
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(result)
}

/// Every change is audited, failed ones included.
pub async fn edit_file_entry(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<EditRequest>,
) -> ApiResult {
    blocking(move || {
        let result = files::edit(&state, &req);
        state.db.log_operation(
            "files",
            &req.action,
            &req.path,
            &user.username,
            &client_ip(&headers),
            if result.is_ok() { "success" } else { "failed" },
        );
        result?;
        if req.action == "save" {
            return Ok(json!({"ok":true,"revision":crate::auth::sha256_hex(&req.content)}));
        }
        Ok(json!({ "ok": true }))
    })
    .await
}
