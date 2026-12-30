//! Search and inspection endpoints for the file manager.
use super::super::scan::scan;
use crate::{
    files,
    http::{error::ApiResult, extract::AdminUser},
    state::AppState,
};
use axum::{Json, extract::State};
use serde_json::json;

pub async fn stream_search(
    State(state): State<AppState>,
    _: AdminUser,
    Json(request): Json<files::Search>,
) -> ApiResult {
    scan(state, move |state, events| {
        let mut sent = 0;
        let result = request.run(state, None, |result| {
            if events.update(|| result.progress(sent))? {
                sent = result.items.len();
            }
            Ok(())
        })?;
        Ok(result.progress(sent))
    })
}

pub async fn find_text(
    State(state): State<AppState>,
    _: AdminUser,
    Json(request): Json<files::FindText>,
) -> ApiResult {
    scan(state, move |state, events| {
        request.run(state, |scanned| {
            events.update(|| json!({ "scanned": scanned }))?;
            Ok(())
        })
    })
}

pub async fn inspect(
    State(state): State<AppState>,
    _: AdminUser,
    Json(request): Json<files::Inspection>,
) -> ApiResult {
    scan(state, move |state, events| {
        request.run(state, |counts| {
            events.update(|| json!(counts))?;
            Ok(())
        })
    })
}
