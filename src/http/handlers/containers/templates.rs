//! Panel-local Compose drafts. Saving or importing a template never invokes Docker.
use crate::{
    catalog::actions::validate_compose_yaml,
    db::Database,
    http::{
        error::{ApiError, ApiResult, ok_json, ok_value},
        extract::{AdminUser, client_ip},
    },
    state::AppState,
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State, rejection::JsonRejection},
    http::{HeaderMap, HeaderValue},
    routing::{get, post, put},
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::json;

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/containers/templates", get(list).post(create))
        .route("/containers/templates/{id}", put(update).delete(remove))
        .route("/containers/templates/batch-delete", post(batch_delete))
        .route(
            "/containers/templates/import",
            // 100 documents of up to 256 KiB each, plus JSON escaping and metadata.
            post(import).layer(DefaultBodyLimit::max(52 * 1024 * 1024)),
        )
}

#[derive(Deserialize)]
struct Search {
    #[serde(default)]
    q: String,
}

#[derive(Serialize)]
struct Template {
    id: i64,
    name: String,
    description: String,
    content: String,
    created_at: i64,
    updated_at: i64,
}

#[derive(Serialize)]
struct List {
    templates: Vec<Template>,
}

async fn list(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(search): Query<Search>,
) -> ApiResult {
    let query = search.q.trim().to_lowercase();
    let templates = state.db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id,name,description,content,created_at,updated_at FROM compose_templates
             ORDER BY updated_at DESC,id DESC",
        )?;
        let mut rows = stmt.query([])?;
        let mut result = Vec::new();
        while let Some(row) = rows.next()? {
            let name: String = row.get(1)?;
            let description: String = row.get(2)?;
            // SQLite lower() is ASCII-only, and user-entered % and _ are literal.
            if !query.is_empty()
                && !name.to_lowercase().contains(&query)
                && !description.to_lowercase().contains(&query)
            {
                continue;
            }
            result.push(Template {
                id: row.get(0)?,
                name,
                description,
                content: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
            });
        }
        Ok(result)
    })?;
    state.db.log_operation(
        "docker",
        "template.read",
        &format!("{} templates", templates.len()),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    let mut response = ok_json(List { templates })?;
    response
        .headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    Ok(response)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    name: Option<String>,
    #[serde(default)]
    description: String,
    content: String,
}

impl Draft {
    fn validate(&self, editing: bool) -> Result<(), ApiError> {
        if self.name.as_deref().map_or(!editing, |name| {
            name.trim().is_empty()
                || name.trim().chars().count() > 100
                || name.chars().any(char::is_control)
        }) {
            return Err(ApiError::bad_request("invalid Compose template name"));
        }
        if self.description.chars().count() > 500 || self.description.contains('\0') {
            return Err(ApiError::bad_request(
                "invalid Compose template description",
            ));
        }
        if self.content.len() > 256 * 1024
            || self.content.contains('\0')
            || validate_compose_yaml(&self.content).is_err()
        {
            return Err(ApiError::bad_request("invalid Compose template YAML"));
        }
        Ok(())
    }

    fn insert(&self, conn: &rusqlite::Connection) -> rusqlite::Result<usize> {
        conn.execute(
            "INSERT INTO compose_templates (name,description,content,created_at,updated_at)
             VALUES (?1,?2,?3,unixepoch(),unixepoch()) ON CONFLICT(name) DO NOTHING",
            params![
                self.name.as_deref().map(str::trim),
                self.description,
                self.content
            ],
        )
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    ids: Vec<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Import {
    templates: Vec<Draft>,
    #[serde(default)]
    overwrite: bool,
}

enum Change {
    Create(Draft),
    Update(i64, Draft),
    Delete(i64),
    BatchDelete(Batch),
    Import(Import),
}

impl Change {
    fn apply(self, db: &Database) -> ApiResult {
        let duplicate = || ApiError::conflict("Compose template name already exists");
        let missing = || ApiError::not_found("Compose template not found");
        match self {
            Self::Create(draft) => {
                draft.validate(false)?;
                let id = db
                    .with_conn(|conn| {
                        Ok((draft.insert(conn)? == 1).then(|| conn.last_insert_rowid()))
                    })?
                    .ok_or_else(duplicate)?;
                ok_value(json!({"id": id}))
            }
            Self::Update(id, draft) => {
                draft.validate(true)?;
                let changed = db
                    .with_conn(|conn| {
                        Ok(conn.execute(
                            "UPDATE compose_templates SET name=coalesce(?1,name),description=?2,
                         content=?3,updated_at=unixepoch() WHERE id=?4",
                            params![
                                draft.name.as_deref().map(str::trim),
                                draft.description,
                                draft.content,
                                id
                            ],
                        )?)
                    })
                    .map_err(|error| {
                        if error
                            .downcast_ref::<rusqlite::Error>()
                            .and_then(rusqlite::Error::sqlite_error_code)
                            == Some(rusqlite::ErrorCode::ConstraintViolation)
                        {
                            duplicate()
                        } else {
                            ApiError::from(error)
                        }
                    })?;
                if changed == 0 {
                    return Err(missing());
                }
                ok_value(json!({"id": id}))
            }
            Self::Delete(id) => {
                let count = db.with_conn(|conn| {
                    Ok(conn.execute("DELETE FROM compose_templates WHERE id=?1", [id])?)
                })?;
                if count == 0 {
                    return Err(missing());
                }
                ok_value(json!({"deleted": count}))
            }
            Self::BatchDelete(batch) => {
                if batch.ids.is_empty() || batch.ids.iter().any(|id| *id <= 0) {
                    return Err(ApiError::bad_request("invalid Compose template selection"));
                }
                let ids = serde_json::to_string(&batch.ids)?;
                let count = db.with_conn(|conn| {
                    Ok(conn.execute(
                        "DELETE FROM compose_templates WHERE id IN (SELECT value FROM json_each(?1))",
                        [ids],
                    )?)
                })?;
                ok_value(json!({"deleted": count}))
            }
            Self::Import(input) => {
                let total = input.templates.len();
                if !(1..=100).contains(&total) {
                    return Err(ApiError::bad_request("invalid Compose template import"));
                }
                // Parse before taking the shared DB lock. One bad row rejects the entire file.
                for draft in &input.templates {
                    draft.validate(false)?;
                }
                let (created, updated) = db.with_conn(|conn| {
                    let tx = conn.unchecked_transaction()?;
                    let (mut created, mut updated) = (0, 0);
                    for draft in input.templates {
                        if draft.insert(&tx)? == 1 {
                            created += 1;
                        } else if input.overwrite {
                            updated += tx.execute(
                                "UPDATE compose_templates SET description=?2,content=?3,
                                 updated_at=unixepoch() WHERE name=?1",
                                params![
                                    draft.name.as_deref().map(str::trim),
                                    draft.description,
                                    draft.content
                                ],
                            )?;
                        }
                    }
                    tx.commit()?;
                    Ok((created, updated))
                })?;
                ok_value(
                    json!({"created":created,"updated":updated,"skipped":total-created-updated}),
                )
            }
        }
    }
}

async fn apply(
    state: AppState,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    change: Change,
) -> ApiResult {
    let (action, target) = match &change {
        Change::Create(draft) => (
            "template.create",
            draft
                .name
                .as_deref()
                .unwrap_or("")
                .trim()
                .chars()
                .take(100)
                .filter(|c| !c.is_control())
                .collect(),
        ),
        Change::Update(id, _) => ("template.update", id.to_string()),
        Change::Delete(id) => ("template.delete", id.to_string()),
        Change::BatchDelete(input) => (
            "template.batch_delete",
            format!("{} templates", input.ids.len()),
        ),
        Change::Import(input) => (
            "template.import",
            format!("{} templates", input.templates.len()),
        ),
    };
    let ip = client_ip(&headers);
    tokio::task::spawn_blocking(move || {
        let result = change.apply(&state.db);
        state.db.log_operation(
            "docker",
            action,
            &target,
            &user.username,
            &ip,
            if result.is_ok() { "success" } else { "failed" },
        );
        result
    })
    .await
    .map_err(|_| ApiError::internal("Compose template operation interrupted"))?
}

// A JSON diagnostic may echo template contents, including credentials.
fn decode<T>(body: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    body.map(|Json(input)| input)
        .map_err(|_| ApiError::bad_request("invalid Compose template request"))
}

async fn create(
    State(state): State<AppState>,
    admin: AdminUser,
    headers: HeaderMap,
    body: Result<Json<Draft>, JsonRejection>,
) -> ApiResult {
    apply(state, admin, headers, Change::Create(decode(body)?)).await
}

async fn update(
    State(state): State<AppState>,
    admin: AdminUser,
    headers: HeaderMap,
    Path((_, id)): Path<(String, i64)>,
    body: Result<Json<Draft>, JsonRejection>,
) -> ApiResult {
    apply(state, admin, headers, Change::Update(id, decode(body)?)).await
}

async fn remove(
    State(state): State<AppState>,
    admin: AdminUser,
    headers: HeaderMap,
    Path((_, id)): Path<(String, i64)>,
) -> ApiResult {
    apply(state, admin, headers, Change::Delete(id)).await
}

async fn batch_delete(
    State(state): State<AppState>,
    admin: AdminUser,
    headers: HeaderMap,
    body: Result<Json<Batch>, JsonRejection>,
) -> ApiResult {
    apply(state, admin, headers, Change::BatchDelete(decode(body)?)).await
}

async fn import(
    State(state): State<AppState>,
    admin: AdminUser,
    headers: HeaderMap,
    body: Result<Json<Import>, JsonRejection>,
) -> ApiResult {
    apply(state, admin, headers, Change::Import(decode(body)?)).await
}
