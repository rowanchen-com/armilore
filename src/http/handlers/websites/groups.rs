//! Site organization is panel metadata. Moving a site never rewrites the vhost.
use super::SiteRevision;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::sites::apply;
use crate::state::AppState;
use anyhow::{Result, ensure};
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::json;

pub async fn list(State(state): State<AppState>, _: AuthUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut query = c.prepare(
            "SELECT id,name,is_default,revision,
             (SELECT COUNT(*) FROM websites WHERE group_id=g.id),
             (SELECT COUNT(*) FROM schedule_site_targets WHERE group_id=g.id)
             FROM website_groups g ORDER BY is_default DESC,name_key,id",
        )?;
        let groups = query.query_map([], |row| {
            Ok(json!({
                "id":row.get::<_,i64>(0)?, "name":row.get::<_,String>(1)?,
                "is_default":row.get::<_,bool>(2)?, "revision":row.get::<_,i64>(3)?,
                "count":row.get::<_,i64>(4)?, "schedules":row.get::<_,i64>(5)?
            }))
        })?;
        Ok(groups.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    id: Option<i64>,
    revision: Option<i64>,
    name: String,
    is_default: bool,
}

pub async fn save(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(edit): Json<Edit>,
) -> ApiResult {
    let name = edit.name.trim();
    if !(1..=48).contains(&name.chars().count()) || name.chars().any(char::is_control) {
        return Err(ApiError::bad_request(
            "enter a group name of 1 to 48 characters",
        ));
    }
    let key = name.to_lowercase();
    let _guard = apply::lock().await;
    let id = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let duplicate: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM website_groups WHERE name_key=?1 AND id<>?2)",
            params![key, edit.id.unwrap_or(0)], |r| r.get(0))?;
        ensure!(!duplicate, "group name already exists");
        if edit.is_default {
            tx.execute(
                "UPDATE website_groups SET is_default=0,revision=revision+1 WHERE is_default=1 AND id<>?1",
                [edit.id.unwrap_or(0)])?;
        }
        let id = if let Some(id) = edit.id {
            let changed = tx.execute(
                "UPDATE website_groups SET name=?1,name_key=?2,is_default=?3,revision=revision+1
                 WHERE id=?4 AND revision=?5",
                params![name,key,edit.is_default,id,edit.revision])?;
            ensure!(changed == 1, "group changed; refresh and try again");
            id
        } else {
            tx.execute("INSERT INTO website_groups(name,name_key,is_default) VALUES(?1,?2,?3)",
                params![name,key,edit.is_default])?;
            tx.last_insert_rowid()
        };
        tx.commit()?;
        Ok(id)
    }).map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "website",
        "website.group.save",
        name,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"id":id}))
}

pub async fn remove(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(expected): Query<SiteRevision>,
) -> ApiResult {
    let _guard = apply::lock().await;
    let name: Option<String> = state.db.with_conn(|c| {
        Ok(c.query_row(
            "DELETE FROM website_groups WHERE id=?1 AND revision=?2 AND is_default=0
             AND NOT EXISTS(SELECT 1 FROM websites WHERE group_id=?1)
             AND NOT EXISTS(SELECT 1 FROM schedule_site_targets WHERE group_id=?1) RETURNING name",
            params![id, expected.revision],
            |row| row.get(0),
        )
        .optional()?)
    })?;
    let name = name.ok_or_else(|| {
        ApiError::bad_request("group changed, is default or still has websites or backup schedules")
    })?;
    state.db.log_operation(
        "website",
        "website.group.delete",
        &name,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"deleted":id}))
}

/// Omitted for new sites follows the default. Zero explicitly leaves a site ungrouped.
pub(super) fn resolve(state: &AppState, requested: Option<i64>) -> Result<Option<i64>> {
    if requested == Some(0) {
        return Ok(None);
    }
    state.db.with_conn(|c| {
        let id = c
            .query_row(
                "SELECT id FROM website_groups WHERE id=?1 OR (?1 IS NULL AND is_default=1)",
                [requested],
                |r| r.get::<_, i64>(0),
            )
            .optional()?;
        ensure!(
            requested.is_none() || id.is_some(),
            "website group no longer exists"
        );
        Ok(id)
    })
}

pub(super) fn move_site(state: &AppState, site: &apply::Site, group_id: i64) -> Result<()> {
    let destination = resolve(state, Some(group_id))?;
    if destination == site.group_id {
        return Ok(());
    }
    state.db.with_conn(|c| {
        let changed = c.execute(
            "UPDATE websites SET group_id=?1,revision=revision+1,updated_at=unixepoch()
             WHERE id=?2 AND revision=?3",
            params![destination, site.id, site.revision],
        )?;
        ensure!(changed == 1, "website changed; refresh and select it again");
        Ok(())
    })
}
