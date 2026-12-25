//! The operation (audit) log: the 120 most recent rows.

use crate::http::error::{ApiResult, ok_json};
use crate::http::extract::AdminUser;
use crate::state::AppState;
use axum::extract::State;
use serde_json::json;

pub async fn list_operation_logs(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, resource, action, target, actor, auth_type, client_ip, status, created_at
             FROM operation_logs ORDER BY id DESC LIMIT 120",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "resource": r.get::<_, String>(1)?,
                "action": r.get::<_, String>(2)?,
                "target": r.get::<_, String>(3)?,
                "actor": r.get::<_, String>(4)?,
                "auth_type": r.get::<_, String>(5)?,
                "client_ip": r.get::<_, String>(6)?,
                "status": r.get::<_, String>(7)?,
                "created_at": r.get::<_, i64>(8)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}
