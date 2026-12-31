//! Web terminal: a WebSocket bridged to a Linux PTY in the data root. Needs an
//! administrator session (not an API token) and an `Origin` header.

mod snippets;

use crate::auth::authenticate_request;
use crate::http::error::ApiError;
use crate::http::extract::AdminSession;
use crate::state::AppState;
use axum::extract::State;
use axum::extract::ws::WebSocketUpgrade;
use axum::http::HeaderMap;
use axum::response::IntoResponse;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::get;

    axum::Router::new()
        .route("/ws/terminal", get(terminal_ws))
        .route(
            "/terminal/snippets",
            get(snippets::list).put(snippets::save),
        )
}

pub async fn terminal_ws(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<crate::pty::ExecQuery>,
    ws: WebSocketUpgrade,
    AdminSession(user): AdminSession,
) -> Result<impl IntoResponse, ApiError> {
    if !headers.contains_key("origin") {
        return Err(ApiError::forbidden(
            "Administrator terminal session required",
        ));
    }
    let cwd = q
        .cwd
        .as_deref()
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute() && path.is_dir())
        .unwrap_or_else(|| state.layout.root.clone());
    Ok(ws.max_message_size(1024 * 1024).on_upgrade(move |socket| {
        crate::pty::serve(
            socket,
            crate::pty::Target::Host(cwd),
            q.cols,
            q.rows,
            move || {
                authenticate_request(&state.db, &headers)
                    .is_some_and(|u| u.id == user.id && u.is_admin())
            },
        )
    }))
}
