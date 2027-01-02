//! File listing, search, text reads and workspace favorites.
pub mod mutations;
mod scans;
mod shares;
pub use scans::{find_text, inspect, stream_search};
pub mod transfer;
pub mod uploads;
use crate::files;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::AdminUser;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{StatusCode, header};
use serde::Deserialize;
use serde_json::{Value, json};

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::extract::DefaultBodyLimit;
    use axum::routing::{delete, get, post, put};

    axum::Router::new()
        .merge(shares::routes())
        .route("/files", get(list_files))
        .route(
            "/files/recovery",
            get(recovery).post(mutations::recover_files),
        )
        .route("/files/recycle", get(recycle).put(update_recycle))
        .route("/files/history", get(file_history))
        .route("/files/read", get(read_file_content))
        .route("/files/preview", get(preview_text))
        .route("/files/preview/find", post(find_text))
        .route("/files/download", get(transfer::download_file))
        .route("/files/batch", post(mutations::batch_files))
        .route("/files/search", get(search_files).post(stream_search))
        .route("/files/size", get(dir_size))
        .route("/files/properties", get(properties))
        .route("/files/inspect", post(inspect))
        .route("/files/archive", get(inspect_archive))
        .route("/files/compress", post(transfer::compress))
        .route("/files/extract", post(transfer::extract))
        .route("/files/fetch-url", post(transfer::fetch_url))
        .route("/files/fetch-url/info", post(transfer::fetch_info))
        .route("/files/ownership", post(mutations::set_ownership))
        .route("/files/favorites", get(list_favorites).post(add_favorite))
        .route("/files/favorites/{id}", delete(delete_favorite))
        .route("/files/upload", post(transfer::upload_file))
        .route("/files/uploads", post(uploads::start))
        .route("/files/uploads/folders", post(uploads::folders))
        .route(
            "/files/uploads/{id}",
            get(uploads::status)
                .post(uploads::append)
                .delete(uploads::discard),
        )
        .route("/files/uploads/{id}/finish", post(uploads::finish))
        .route(
            "/files/edit",
            post(mutations::edit_file_entry)
                .layer(DefaultBodyLimit::max(12 * 1024 * 1024))
                .merge(
                    put(mutations::save_text)
                        .layer(DefaultBodyLimit::max(crate::files::EDIT_LIMIT)),
                ),
        )
}

// A default for new deletion confirmations only. Legacy clients must never silently purge.
const RECYCLE: &str = "files.recycle";
#[derive(Deserialize)]
struct Recycle {
    enabled: bool,
}
async fn recycle(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    blocking(move || {
        Ok(json!({"enabled":state.db.get_setting(RECYCLE)?.as_deref()!=Some("false")}))
    })
    .await
}
async fn update_recycle(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: axum::http::HeaderMap,
    Json(req): Json<Recycle>,
) -> ApiResult {
    blocking(move || {
        let value = req.enabled.to_string();
        state.db.set_setting(RECYCLE, &value)?;
        state.db.log_operation(
            "files",
            "recycle.default",
            &value,
            &user.username,
            &crate::http::extract::client_ip(&headers),
            "success",
        );
        Ok(json!({"enabled":req.enabled}))
    })
    .await
}

#[derive(Deserialize)]
pub struct FileListQuery {
    #[serde(default)]
    path: String,
}

pub(super) fn file_error(err: anyhow::Error) -> ApiError {
    let status = if err.is::<files::RevisionConflict>() {
        StatusCode::CONFLICT
    } else if err.is::<files::resumable::UploadChanged>() {
        StatusCode::PRECONDITION_FAILED
    } else if err.is::<files::ChecksumMismatch>() {
        StatusCode::UNPROCESSABLE_ENTITY
    } else {
        use std::io::ErrorKind;
        match err
            .downcast_ref::<std::io::Error>()
            .map(std::io::Error::kind)
        {
            Some(ErrorKind::TimedOut) => StatusCode::REQUEST_TIMEOUT,
            Some(ErrorKind::StorageFull) => StatusCode::INSUFFICIENT_STORAGE,
            Some(ErrorKind::FileTooLarge) => StatusCode::PAYLOAD_TOO_LARGE,
            Some(ErrorKind::NotFound) => StatusCode::NOT_FOUND,
            _ => StatusCode::BAD_REQUEST,
        }
    };
    ApiError {
        status,
        message: err.to_string(),
    }
}

pub(super) async fn blocking<F>(func: F) -> ApiResult
where
    F: FnOnce() -> anyhow::Result<Value> + Send + 'static,
{
    let value = tokio::task::spawn_blocking(func)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(file_error)?;
    let mut response = ok_value(value)?;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("private, no-store"),
    );
    Ok(response)
}

pub async fn list_files(
    State(state): State<AppState>,
    Query(q): Query<files::Listing>,
    AdminUser(user): AdminUser,
) -> ApiResult {
    directory_read(&files::DIRECTORY_LISTINGS, move |cancelled| {
        q.read(&state, &user, cancelled)
    })
    .await
}

// Hold the permit until the blocking work actually exits, even after the
// client has closed the request or moved to a different directory.
async fn directory_read(
    slots: &'static tokio::sync::Semaphore,
    read: impl FnOnce(&dyn Fn() -> bool) -> anyhow::Result<Value> + Send + 'static,
) -> ApiResult {
    let permit = slots
        .acquire()
        .await
        .map_err(|err| ApiError::internal(err.to_string()))?;
    cancellable(move |cancelled| {
        let _permit = permit;
        read(cancelled)
    })
    .await
}

async fn cancellable(
    work: impl FnOnce(&dyn Fn() -> bool) -> anyhow::Result<Value> + Send + 'static,
) -> ApiResult {
    let (sender, receiver) = tokio::sync::oneshot::channel::<()>();
    let result = blocking(move || work(&|| sender.is_closed())).await;
    drop(receiver);
    result
}

pub async fn inspect_archive(
    State(state): State<AppState>,
    Query(q): Query<FileListQuery>,
    _: AdminUser,
) -> ApiResult {
    directory_read(&files::FILE_PREVIEWS, move |cancelled| {
        files::inspect_archive(&state, &q.path, cancelled)
    })
    .await
}

pub async fn preview_text(
    State(state): State<AppState>,
    Query(window): Query<files::TextWindow>,
    _: AdminUser,
) -> ApiResult {
    blocking(move || window.read(&state)).await
}

pub async fn read_file_content(
    State(state): State<AppState>,
    Query(query): Query<files::ReadText>,
    _: AdminUser,
) -> ApiResult {
    blocking(move || query.read(&state)).await
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    path: String,
    id: Option<String>,
    #[serde(default)]
    before: String,
}

pub async fn file_history(
    State(state): State<AppState>,
    Query(query): Query<HistoryQuery>,
    _: AdminUser,
) -> ApiResult {
    if let Some(id) = query.id {
        return blocking(move || files::recovery::text_version(&state, &query.path, &id)).await;
    }
    let request = files::recovery::Query::history(query.before);
    directory_read(&files::DIRECTORY_LISTINGS, move |cancelled| {
        request.page(&state, Some(&query.path), cancelled)
    })
    .await
}

pub async fn recovery(
    State(state): State<AppState>,
    Query(query): Query<files::recovery::Query>,
    _: AdminUser,
) -> ApiResult {
    directory_read(&files::DIRECTORY_LISTINGS, move |cancelled| {
        query.page(&state, None, cancelled)
    })
    .await
}

#[derive(Deserialize)]
pub struct SearchQuery {
    #[serde(default)]
    dir: String,
    query: String,
    #[serde(default)]
    content: bool,
    #[serde(default)]
    show_hidden: bool,
    #[serde(default = "default_max")]
    max_results: usize,
}

fn default_max() -> usize {
    100
}

pub async fn search_files(
    State(state): State<AppState>,
    Query(q): Query<SearchQuery>,
    _: AdminUser,
) -> ApiResult {
    blocking(move || {
        files::search_workspace(
            &state,
            &q.dir,
            &q.query,
            q.content,
            q.show_hidden,
            q.max_results,
        )
    })
    .await
}

#[derive(Deserialize)]
pub struct PathQuery {
    path: String,
}

pub async fn dir_size(
    State(state): State<AppState>,
    Query(q): Query<PathQuery>,
    _: AdminUser,
) -> ApiResult {
    directory_read(&files::FILE_PREVIEWS, move |cancelled| {
        files::directory_size(&state, &q.path, cancelled)
    })
    .await
}

pub async fn properties(
    State(state): State<AppState>,
    Query(q): Query<PathQuery>,
    _: AdminUser,
) -> ApiResult {
    blocking(move || files::properties(&state, &q.path)).await
}

pub async fn list_favorites(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = files::list_favorites(&state).map_err(|e| ApiError::internal(e.to_string()))?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct FavoriteRequest {
    #[serde(default)]
    label: String,
    path: String,
}

pub async fn add_favorite(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<FavoriteRequest>,
) -> ApiResult {
    let id = files::add_favorite(&state, &req.label, &req.path)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({ "id": id }))
}

pub async fn delete_favorite(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    files::delete_favorite(&state, id).map_err(|e| ApiError::internal(e.to_string()))?;
    ok_value(json!({ "deleted": id }))
}
