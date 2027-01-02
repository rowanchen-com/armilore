//! Versioned per-user command library. The server stores commands, never runs them.
use crate::{
    credentials::Store,
    http::{
        error::{ApiError, ApiResult, ok_json},
        extract::{AdminSession, client_ip},
    },
    state::AppState,
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, HeaderValue, header},
};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Snippet {
    #[serde(default)]
    group: String,
    id: String,
    name: String,
    command: String,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct Library {
    revision: i64,
    items: Vec<Snippet>,
}

pub(super) async fn list(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
) -> ApiResult {
    let stored: Option<(i64, String)> = state.db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT revision,payload FROM terminal_libraries WHERE user_id=?1",
            [user.id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
    })?;
    let library = if let Some((revision, payload)) = stored {
        let body = Store::Terminal.open(&state.layout, user.id, "snippets", &payload)?;
        Library {
            revision,
            items: serde_json::from_str(&body)?,
        }
    } else {
        Library::default()
    };
    let mut response = ok_json(library)?;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

pub(super) async fn save(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(library): Json<Library>,
) -> ApiResult {
    let mut ids = HashSet::new();
    if library.revision < 0
        || library.items.len() > 256
        || library.items.iter().any(|item| {
            item.id.is_empty()
                || item.id.len() > 64
                || !item
                    .id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                || !ids.insert(&item.id)
                || item.group.chars().count() > 60
                || item.group.chars().any(char::is_control)
                || item.name.trim().is_empty()
                || item.name.chars().count() > 60
                || item.name.chars().any(char::is_control)
                || item.command.trim().is_empty()
                || item.command.chars().count() > 4096
                || item.command.chars().any(char::is_control)
        })
    {
        return Err(ApiError::bad_request("invalid terminal command library"));
    }
    let body = serde_json::to_string(&library.items)?;
    if body.len() > 512 * 1024 {
        return Err(ApiError::bad_request(
            "terminal command library exceeds 512 KiB",
        ));
    }
    let saved=state.db.with_conn(|c|{
        let payload=Store::Terminal.seal(&state.layout,user.id,"snippets",&body)?;
        Ok(if library.revision==0 {
            c.execute("INSERT INTO terminal_libraries(user_id,revision,payload) VALUES(?1,1,?2) ON CONFLICT(user_id) DO NOTHING",params![user.id,payload])?
        }else {
            c.execute("UPDATE terminal_libraries SET revision=revision+1,payload=?2 WHERE user_id=?1 AND revision=?3",params![user.id,payload,library.revision])?
        })
    })?;
    if saved == 0 {
        return Err(ApiError::conflict(
            "command library changed on another device, refresh before saving",
        ));
    }
    state.db.log_operation(
        "terminal",
        "snippets.save",
        "",
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_json(library.revision + 1)
}
