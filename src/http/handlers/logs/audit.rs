//! Sign-in and operation history share the same boundary for paging, exporting and cleanup.
use super::common::{default_page, default_page_size, escape_like};
use crate::db::classify_ip_location;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use rusqlite::{Connection, OpenFlags, params_from_iter, types::Value};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AuditQuery {
    #[serde(default)]
    resource: String,
    #[serde(default)]
    actor: String,
    #[serde(default)]
    action: String,
    #[serde(default)]
    auth_type: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    search: String,
    from: Option<i64>,
    until: Option<i64>,
    through: Option<i64>,
    expected_count: Option<i64>,
    before: Option<i64>,
    #[serde(default)]
    batch: bool,
    #[serde(default = "default_page")]
    page: i64,
    #[serde(default = "default_page_size")]
    page_size: i64,
}

#[derive(Clone, Copy)]
enum Log {
    Operations,
    Access,
}

impl Log {
    fn table(self) -> &'static str {
        match self {
            Self::Operations => "operation_logs",
            Self::Access => "panel_login_logs",
        }
    }

    fn filter(self, q: &AuditQuery) -> Result<(String, Vec<Value>), ApiError> {
        if matches!(self, Self::Access)
            && (!q.action.is_empty() || !q.resource.is_empty() || !q.auth_type.is_empty())
            || q.from.zip(q.until).is_some_and(|(a, b)| a >= b)
            || q.through.is_some_and(|id| id < 0)
        {
            return Err(ApiError::bad_request("invalid log filters"));
        }
        let mut sql = format!("{} WHERE id <= ?1", self.table());
        let mut args = vec![Value::Integer(q.through.unwrap_or_default())];
        for (field, value) in [
            ("resource", &q.resource),
            ("auth_type", &q.auth_type),
            ("status", &q.status),
            ("action", &q.action),
            (
                if matches!(self, Self::Operations) {
                    "actor"
                } else {
                    "username"
                },
                &q.actor,
            ),
        ] {
            if !value.is_empty() {
                sql.push_str(&format!(" AND {field} = ?"));
                args.push(Value::Text(value.clone()));
            }
        }
        if let Some(start) = q.from {
            sql.push_str(" AND created_at >= ?");
            args.push(start.into());
        }
        if let Some(end) = q.until {
            sql.push_str(" AND created_at < ?");
            args.push(end.into());
        }
        let search = q.search.trim();
        if !search.is_empty() {
            let columns = match self {
                Self::Operations => [
                    "resource",
                    "action",
                    "target",
                    "actor",
                    "client_ip",
                    "auth_type",
                ],
                Self::Access => [
                    "username",
                    "client_ip",
                    "location",
                    "user_agent",
                    "reason",
                    "status",
                ],
            };
            args.push(escape_like(&search.to_lowercase()).into());
            let predicate =
                columns.map(|field| format!("lower({field}) LIKE ?{} ESCAPE '!'", args.len()));
            sql.push_str(&format!(" AND ({})", predicate.join(" OR ")));
        }
        Ok((sql, args))
    }

    fn read_rows(
        self,
        c: &Connection,
        filter: &str,
        mut args: Vec<Value>,
        before: Option<i64>,
        size: i64,
        offset: i64,
    ) -> rusqlite::Result<Vec<serde_json::Value>> {
        let columns = match self {
            Self::Operations => "resource, action, target, actor, auth_type",
            Self::Access => "username, location, user_agent, reason",
        };
        let mut sql = format!("SELECT id, status, client_ip, created_at, {columns} FROM {filter}");
        if let Some(id) = before {
            sql.push_str(" AND id < ?");
            args.push(id.into());
        }
        sql.push_str(" ORDER BY id DESC LIMIT ?");
        args.push(size.into());
        if offset > 0 {
            sql.push_str(" OFFSET ?");
            args.push(offset.into());
        }
        let mut stmt = c.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(&args), |row| {
            let ip: String = row.get(2)?;
            let mut item = match self {
                Self::Operations => json!({
                    "resource":row.get::<_,String>(4)?, "action":row.get::<_,String>(5)?,
                    "target":row.get::<_,String>(6)?, "actor":row.get::<_,String>(7)?,
                    "auth_type":row.get::<_,String>(8)?
                }),
                Self::Access => {
                    let loc: String = row.get(5)?;
                    json!({
                        "username":row.get::<_,String>(4)?,
                        "location": if loc.is_empty() {classify_ip_location(&ip)} else {loc},
                        "user_agent":row.get::<_,String>(6)?, "reason":row.get::<_,String>(7)?
                    })
                }
            };
            item["id"] = row.get::<_, i64>(0)?.into();
            item["status"] = row.get::<_, String>(1)?.into();
            item["client_ip"] = ip.into();
            item["created_at"] = row.get::<_, i64>(3)?.into();
            Ok(item)
        })?;
        rows.collect()
    }

    async fn list(self, state: AppState, q: AuditQuery) -> ApiResult {
        if (q.batch || q.before.is_some()) && (q.through.is_none() || q.expected_count.is_none())
            || q.before.is_some_and(|id| id <= 0)
        {
            return Err(ApiError::bad_request(
                "missing log selection or invalid cursor",
            ));
        }
        let (filter, mut args) = self.filter(&q)?;
        let size = q.page_size.clamp(10, 200);
        // Keep long-running LIKE scans off the request executor and the shared writer.
        // A read-only WAL snapshot keeps counts, menu items and rows consistent.
        let path = state.layout.db_path();
        let data =
            tokio::task::spawn_blocking(move || -> anyhow::Result<Option<serde_json::Value>> {
                let mut reader = Connection::open_with_flags(
                    path,
                    OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
                )?;
                let snapshot = reader.transaction()?;
                let c = &snapshot;
                let through = match q.through {
                    Some(id) => id,
                    None => c.query_row(
                        &format!("SELECT COALESCE(max(id),0) FROM {}", self.table()),
                        [],
                        |r| r.get(0),
                    )?,
                };
                args[0] = through.into();
                if q.batch {
                    // Audit rows are append-only with AUTOINCREMENT IDs. Exclude new entries
                    // and detect removals, even of earlier batches, before closing the file.
                    let mut items =
                        self.read_rows(c, &filter, args.clone(), q.before, size + 1, 0)?;
                    let more = items.len() > size as usize;
                    if !more && Some(count(c, &filter, &args)?) != q.expected_count {
                        return Ok(None);
                    }
                    items.truncate(size as usize);
                    return Ok(Some(json!({"items":items,"more":more})));
                }
                let total = count(c, &filter, &args)?;
                if q.expected_count.is_some_and(|n| n != total) {
                    return Ok(None);
                }
                let page = q.page.clamp(1, 1 + (total - 1).max(0) / size);
                let offset = if q.before.is_some() {
                    0
                } else {
                    (page - 1) * size
                };
                let rows = self.read_rows(c, &filter, args, q.before, size, offset)?;
                let resources = match self {
                    Self::Operations => {
                        let mut stmt = c.prepare(
                            "SELECT DISTINCT resource FROM operation_logs
                         WHERE resource<>'' AND id<=?1 ORDER BY resource",
                        )?;
                        stmt.query_map([through], |r| r.get::<_, String>(0))?
                            .collect::<rusqlite::Result<Vec<_>>>()?
                    }
                    Self::Access => Vec::new(),
                };
                Ok(Some(json!({
                    "items": rows, "resources": resources, "total": total,
                    "page": page, "page_size": size, "through": through
                })))
            })
            .await
            .map_err(|e| ApiError::internal(e.to_string()))??;
        let mut response = ok_value(data.ok_or_else(selection_changed)?)?;
        response.headers_mut().insert(
            "cache-control",
            axum::http::HeaderValue::from_static("no-store"),
        );
        Ok(response)
    }

    fn clear(self, state: AppState, q: AuditQuery, actor: &str, headers: &HeaderMap) -> ApiResult {
        if q.batch || q.before.is_some() {
            return Err(ApiError::bad_request(
                "cannot clear a cursor or export request",
            ));
        }
        let (filter, args) = self.filter(&q)?;
        let (Some(through), Some(expected)) = (q.through, q.expected_count) else {
            return Err(ApiError::bad_request(
                "refresh the log selection before deleting",
            ));
        };
        let deleted = state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            if expected <= 0 || count(&tx, &filter, &args)? != expected {
                return Ok(false);
            }
            tx.execute(&format!("DELETE FROM {filter}"), params_from_iter(&args))?;
            tx.commit()?;
            Ok(true)
        })?;
        if !deleted {
            return Err(selection_changed());
        }
        let action = match self {
            Self::Operations => "clear_operations",
            Self::Access => "clear_access",
        };
        state.db.log_operation(
            "logs",
            action,
            &format!("{} · {expected} · id ≤ {through}", self.table()),
            actor,
            &client_ip(headers),
            "success",
        );
        ok_value(json!({"cleared":true,"count":expected}))
    }
}

fn selection_changed() -> ApiError {
    ApiError {
        status: StatusCode::CONFLICT,
        message: "log selection changed".into(),
    }
}

fn count(c: &Connection, filter: &str, args: &[Value]) -> rusqlite::Result<i64> {
    c.query_row(
        &format!("SELECT COUNT(*) FROM {filter}"),
        params_from_iter(args),
        |r| r.get(0),
    )
}

pub async fn list_operation_logs(
    State(state): State<AppState>,
    Query(q): Query<AuditQuery>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let audit = q.batch && q.before.is_none();
    let result = Log::Operations.list(state.clone(), q).await;
    if audit {
        state.db.log_operation(
            "logs",
            "export",
            "operations",
            &user.username,
            &client_ip(&headers),
            if result.is_ok() { "success" } else { "failed" },
        );
    }
    result
}

pub async fn list_access_logs(
    State(state): State<AppState>,
    Query(q): Query<AuditQuery>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let audit = q.batch && q.before.is_none();
    let result = Log::Access.list(state.clone(), q).await;
    if audit {
        state.db.log_operation(
            "logs",
            "export",
            "access",
            &user.username,
            &client_ip(&headers),
            if result.is_ok() { "success" } else { "failed" },
        );
    }
    result
}

pub async fn clear_operation_logs(
    State(state): State<AppState>,
    Query(q): Query<AuditQuery>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    Log::Operations.clear(state, q, &user.username, &headers)
}

pub async fn clear_access_logs(
    State(state): State<AppState>,
    Query(q): Query<AuditQuery>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    Log::Access.clear(state, q, &user.username, &headers)
}
