//! Reusable, named installation choices. Templates contain only the selected
//! items of one non-secret multiple-choice field, never a whole form.
use crate::{
    catalog::actions::validate_selection,
    http::{
        error::{ApiError, ApiResult, ok_json, ok_value},
        extract::{AdminUser, client_ip},
    },
    state::AppState,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Deserialize)]
pub struct Change {
    name: String,
    value: String,
    #[serde(default)]
    id: i64,
    #[serde(default)]
    revision: i64,
}
#[derive(Deserialize)]
pub struct Delete {
    id: i64,
    revision: i64,
}

#[derive(Serialize)]
struct Selection {
    id: i64,
    revision: i64,
    name: String,
    value: String,
}

fn conflict() -> ApiError {
    ApiError {
        status: StatusCode::CONFLICT,
        message: "selection changed, name is in use or limit reached".into(),
    }
}

pub async fn list(
    State(state): State<AppState>,
    _: AdminUser,
    Path((_, package, field)): Path<(String, String, String)>,
) -> ApiResult {
    // A removed catalog field does not invalidate the operator's saved choices.
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id,revision,name,selection FROM app_selections
             WHERE package=?1 AND field=?2 ORDER BY name",
        )?;
        let rows = stmt.query_map(params![package, field], |r| {
            Ok(Selection {
                id: r.get(0)?,
                revision: r.get(1)?,
                name: r.get(2)?,
                value: r.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(items)
}

pub async fn save(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Path((_, package, key)): Path<(String, String, String)>,
    headers: HeaderMap,
    Json(req): Json<Change>,
) -> ApiResult {
    let name = req.name.trim();
    if name.is_empty()
        || name.chars().count() > 64
        || name.chars().any(char::is_control)
        || req.id < 0
        || req.revision < 0
        || (req.id == 0) != (req.revision == 0)
    {
        return Err(ApiError::bad_request("invalid selection name or revision"));
    }
    let _guard = super::action_checkout()?;
    let app = state
        .catalog
        .package_for_install(&package)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let field = app
        .actions
        .iter()
        .find(|a| a.id == "install")
        .and_then(|a| a.fields.iter().find(|f| f.key == key))
        .filter(|f| {
            f.kind == "multiple"
                && f.choices.is_none()
                && (!f.options.is_empty() || f.suggest == "workbench/extensions")
        })
        .ok_or_else(|| ApiError::bad_request("field does not allow templates"))?;
    validate_selection(field, &req.value).map_err(|e| ApiError::bad_request(e.to_string()))?;

    // Unique names and revisions are checked atomically, even across tabs.
    let id = state
        .db
        .with_conn(|c| {
            let saved = if req.id == 0 {
                c.query_row(
                    "INSERT INTO app_selections(package,field,name,selection)
                 SELECT ?1,?2,?3,?4 WHERE
                  (SELECT count(*) FROM app_selections WHERE package=?1 AND field=?2)<64
                 ON CONFLICT(package,field,name) DO NOTHING RETURNING id",
                    params![package, key, name, req.value],
                    |r| r.get::<_, i64>(0),
                )
                .optional()?
            } else {
                c.query_row(
                    "UPDATE app_selections SET name=?3,selection=?4,revision=revision+1
                 WHERE package=?1 AND field=?2 AND id=?5 AND revision=?6
                 AND NOT EXISTS (SELECT 1 FROM app_selections WHERE package=?1
                    AND field=?2 AND name=?3 AND id<>?5) RETURNING id",
                    params![package, key, name, req.value, req.id, req.revision],
                    |r| r.get::<_, i64>(0),
                )
                .optional()?
            };
            Ok(saved)
        })?
        .ok_or_else(conflict)?;
    state.db.log_operation(
        "apps",
        if req.id == 0 {
            "create_selection"
        } else {
            "update_selection"
        },
        &format!("{package}/{key} #{id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"id":id}))
}

pub async fn remove(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Path((_, package, field)): Path<(String, String, String)>,
    Query(q): Query<Delete>,
    headers: HeaderMap,
) -> ApiResult {
    let deleted = state.db.with_conn(|c| {
        Ok(c.execute(
            "DELETE FROM app_selections WHERE package=?1 AND field=?2 AND id=?3 AND revision=?4",
            params![package, field, q.id, q.revision],
        )?)
    })?;
    if deleted != 1 {
        return Err(conflict());
    }
    state.db.log_operation(
        "apps",
        "delete_selection",
        &format!("{package}/{field} #{}", q.id),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"deleted":q.id}))
}
