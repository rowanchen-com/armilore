//! Audited file and permission changes.
use super::blocking;
use crate::files::{self, EditRequest};
use crate::http::error::ApiResult;
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::{
    extract::{Query, State},
    http::HeaderMap,
};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub struct SaveQuery {
    path: String,
    revision: String,
    #[serde(default)]
    source: String,
    #[serde(default)]
    encoding: String,
}

// Raw text keeps the request limit equal to the byte limit even for files
// containing mostly backslashes, tabs or quotes. Use the same audited save.
pub async fn save_text(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(query): Query<SaveQuery>,
    content: String,
) -> ApiResult {
    let req = EditRequest {
        action: "save".into(),
        path: query.path,
        revision: query.revision,
        content,
        ..Default::default()
    };
    blocking(move || {
        let saved = files::save_text(&state, &req, &query.source, &query.encoding);
        state.db.log_operation(
            "files",
            "save",
            &req.path,
            &user.username,
            &client_ip(&headers),
            if saved.is_ok() { "success" } else { "failed" },
        );
        Ok(json!({"ok":true,"revision":saved?}))
    })
    .await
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

pub async fn recover_files(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<files::recovery::Request>,
) -> ApiResult {
    super::cancellable(move |cancelled| {
        let result = req.run(&state, cancelled);
        let completed = result
            .as_ref()
            .ok()
            .and_then(|value| value["processed"].as_u64())
            .unwrap_or_default();
        let success = result.is_ok() && completed == req.ids.len() as u64;
        let target = if let [id] = req.ids.as_slice() {
            result
                .as_ref()
                .ok()
                .and_then(|value| value["source"].as_str())
                .map_or_else(|| id.clone(), |path| format!("{path} ({id})"))
        } else {
            format!("{completed}/{} recovery entries", req.ids.len())
        };
        state.db.log_operation(
            "files",
            req.operation(),
            &target,
            &user.username,
            &client_ip(&headers),
            if success { "success" } else { "failed" },
        );
        result
    })
    .await
}

pub async fn batch_files(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<files::BatchRequest>,
) -> ApiResult {
    blocking(move || {
        let ip = client_ip(&headers);
        let result = if req.background {
            // Accepted jobs record their final status in the worker. Rejected
            // submissions still go through the normal failure audit below.
            match req.enqueue(state.clone(), user.username.clone(), ip.clone()) {
                Ok(id) => return Ok(json!({"task_id":id})),
                Err(error) => Err(error),
            }
        } else {
            req.run(&state)
        };
        let completed = result
            .as_ref()
            .map_or(0, |v| v["processed"].as_u64().unwrap_or(0));
        let success = result.is_ok() && completed == req.paths.len() as u64;
        state.db.log_operation(
            "files",
            &format!("batch_{}", req.action),
            &format!("{completed}/{} items", req.paths.len()),
            &user.username,
            &ip,
            if success { "success" } else { "failed" },
        );
        result
    })
    .await
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Ownership {
    One(files::OwnershipRequest),
    Many(Vec<files::OwnershipRequest>),
}

pub async fn set_ownership(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(request): Json<Ownership>,
) -> ApiResult {
    blocking(move || {
        let ip = client_ip(&headers);
        let apply = |req: &files::OwnershipRequest| {
            let result = files::apply_ownership(&state, req);
            state.db.log_operation(
                "files",
                "ownership",
                &req.path,
                &user.username,
                &ip,
                if result.is_ok() { "success" } else { "failed" },
            );
            result
        };
        match request {
            Ownership::One(req) => apply(&req),
            Ownership::Many(entries) => {
                anyhow::ensure!((1..=200).contains(&entries.len()), "select 1 to 200 items");
                let mut paths = std::collections::HashSet::new();
                for req in &entries {
                    anyhow::ensure!(paths.insert(&req.path), "duplicate source paths");
                }
                let mut batch = files::BatchResult::default();
                for req in &entries {
                    batch.record(&req.path, apply(req).map(|_| ()));
                }
                Ok(batch.summary("ownership"))
            }
        }
    })
    .await
}
