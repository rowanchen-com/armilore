//! Host logs from the Linux system journal.
mod journal;

use super::common::default_page_usize;
use crate::http::error::ApiResult;
use crate::http::extract::AdminUser;
use axum::extract::Query;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub struct HostLogsQuery {
    #[serde(default)]
    priority: String,
    #[serde(default)]
    export: bool,
    #[serde(default)]
    service: String,
    #[serde(default)]
    search: String,
    #[serde(default)]
    since: String,
    #[serde(default = "default_page_usize")]
    page: usize,
    #[serde(default = "default_host_page_size")]
    page_size: usize,
    cursor: Option<String>,
    anchor: Option<i64>,
    from: Option<i64>,
    until: Option<i64>,
}

fn default_host_page_size() -> usize {
    50
}

#[derive(Serialize)]
struct HostLogItem {
    time: String,
    timestamp: i64,
    priority: String,
    service: String,
    message: String,
}

pub async fn list_host_logs(
    Query(q): Query<HostLogsQuery>,
    AdminUser(user): AdminUser,
    axum::extract::State(state): axum::extract::State<crate::state::AppState>,
    headers: axum::http::HeaderMap,
) -> ApiResult {
    let export = q.export;
    let page = q.page.max(1);
    let page_size = q.page_size.clamp(20, 200);

    let mut res = journal::page(q, page, page_size).await?;
    if export {
        state.db.log_operation(
            "logs",
            "export",
            "host",
            &user.username,
            &crate::http::extract::client_ip(&headers),
            "success",
        );
    }
    res.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(res)
}
