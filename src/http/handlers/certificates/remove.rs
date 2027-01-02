//! Recheck bindings and the confirmed ACME attempt inside each deletion transaction.

use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub(super) struct Confirmation {
    order_id: Option<i64>,
    last_task_id: Option<i64>,
}

#[derive(Deserialize)]
struct Item {
    id: i64,
    #[serde(flatten)]
    confirmation: Confirmation,
}

#[derive(Deserialize)]
pub(super) struct Batch {
    items: Vec<Item>,
}

pub(super) async fn single(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    Query(request): Query<Confirmation>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let _guard = crate::sites::apply::lock().await;
    if let Some(reason) = remove(&state, id, request, &user.username, &client_ip(&headers))? {
        if reason["reason"] == "missing" {
            return Err(ApiError::not_found("certificate not found"));
        }
        let message = if reason["reason"] == "bound" {
            "certificate is bound to the panel or websites"
        } else {
            "certificate has an unconfirmed or active ACME order"
        };
        return Ok((
            StatusCode::CONFLICT,
            Json(json!({
                "ok":false,"error":message,"reason":reason["reason"],
                "bound_sites":reason["bound_sites"],"bound_panel":reason["bound_panel"],
            })),
        )
            .into_response());
    }
    ok_value(json!({"deleted":id}))
}

pub(super) async fn batch(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Batch>,
) -> ApiResult {
    if !(1..=100).contains(&req.items.len()) {
        return Err(ApiError::bad_request("select up to 100 certificates"));
    }
    let _guard = crate::sites::apply::lock().await;
    let ip = client_ip(&headers);
    let mut deleted = Vec::new();
    let mut skipped = Vec::new();
    for item in req.items {
        if let Some(reason) = remove(&state, item.id, item.confirmation, &user.username, &ip)? {
            skipped.push(reason);
        } else {
            deleted.push(item.id);
        }
    }
    ok_value(json!({"deleted":deleted,"skipped":skipped}))
}

fn remove(
    state: &AppState,
    id: i64,
    request: Confirmation,
    actor: &str,
    ip: &str,
) -> anyhow::Result<Option<Value>> {
    let skipped = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let panel = tx.query_row("SELECT bound_panel FROM certificates WHERE id=?1", [id],
            |r| r.get::<_,bool>(0)).optional()?;
        let sites: String = tx.query_row(
            "SELECT json_group_array(json_object('id',id,'name',name,'domain',primary_domain,'enabled',enabled))
             FROM websites WHERE json_extract(spec_json,'$.certificate_id')=?1", [id], |r| r.get(0),
        )?;
        let sites: Vec<Value> = serde_json::from_str(&sites)?;
        let reject = |reason:&str| Some(json!({
            "id":id,"reason":reason,"bound_panel":panel.unwrap_or_default(),"bound_sites":sites
        }));
        if panel.is_none() {
            return Ok(reject("missing"));
        }
        if panel == Some(true) || !sites.is_empty() {
            return Ok(reject("bound"));
        }
        if let Some(order) = request.order_id {
            let removed = tx.execute(
                "DELETE FROM acme_orders WHERE id=?1 AND certificate_id=?2 AND last_task_id=?3
                 AND status NOT IN ('issuing','deploying') AND json_array_length(pending_sites)=0",
                params![order, id, request.last_task_id],
            )?;
            if removed == 0 {
                return Ok(reject("order"));
            }
        }
        let deleted = tx.execute(
            "DELETE FROM certificates WHERE id=?1 AND bound_panel=0
             AND NOT EXISTS(SELECT 1 FROM websites WHERE json_extract(spec_json,'$.certificate_id')=?1)
             AND NOT EXISTS(SELECT 1 FROM acme_orders WHERE certificate_id=?1)",
            [id],
        )?;
        if deleted == 0 {
            return Ok(reject("order"));
        }
        tx.commit()?;
        Ok(None)
    })?;
    if skipped.is_some() {
        return Ok(skipped);
    }
    if let Some(order) = request.order_id {
        state.db.log_operation(
            "certificate",
            "delete",
            &format!("acme-order#{order}"),
            actor,
            ip,
            "success",
        );
    }
    for extension in ["pem", "key"] {
        for file in [
            state
                .layout
                .site_cert_dir()
                .join(format!("site-{id}.{extension}")),
            state
                .layout
                .root
                .join(format!("panel/cert/site-{id}.{extension}")),
        ] {
            if file.parent().is_some_and(|p| p.is_symlink()) {
                continue;
            }
            if let Err(err) = std::fs::remove_file(file)
                && err.kind() != std::io::ErrorKind::NotFound
            {
                tracing::warn!("certificate file cleanup: {err}");
            }
        }
    }
    state.db.log_operation(
        "certificate",
        "delete",
        &id.to_string(),
        actor,
        ip,
        "success",
    );
    Ok(None)
}
