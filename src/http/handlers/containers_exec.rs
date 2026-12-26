//! Browser session guard for local interactive Docker terminals.
use crate::http::{error::ApiError, extract::AdminUser};
use crate::{
    docker::valid_name,
    pty::{ExecQuery, Target, allowed_shell},
    state::AppState,
};
use axum::{
    extract::{Path, Query, State, ws::WebSocketUpgrade},
    http::HeaderMap,
    response::IntoResponse,
};

pub async fn container_exec_ws(
    State(state): State<AppState>,
    Path((_entrance, target)): Path<(String, String)>,
    Query(q): Query<ExecQuery>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
    AdminUser(user): AdminUser,
) -> Result<impl IntoResponse, ApiError> {
    if !state.full_host_access || user.id == 0 || !headers.contains_key("origin") {
        return Err(ApiError::forbidden(
            "Linux host access and administrator session required",
        ));
    }
    if !valid_name(&target) {
        return Err(ApiError::bad_request("invalid container name or ID"));
    }
    let Some(shell) = allowed_shell(&q.shell) else {
        return Err(ApiError::bad_request(
            "shell must be /bin/sh, /bin/bash, /bin/ash, or /bin/zsh",
        ));
    };
    let cols = q.cols;
    let rows = q.rows;
    Ok(ws.max_message_size(1024 * 1024).on_upgrade(move |socket| {
        crate::pty::serve(
            socket,
            Target::Container(target, shell),
            cols,
            rows,
            move || {
                crate::auth::authenticate_request(&state.db, &headers)
                    .is_some_and(|u| u.id == user.id && u.is_admin())
            },
        )
    }))
}
