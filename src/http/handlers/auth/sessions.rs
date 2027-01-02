use super::*;
fn current(headers: &HeaderMap, user: i64) -> Result<String, ApiError> {
    extract_cookie(headers, SESSION_COOKIE)
        .filter(|_| user > 0)
        .map(sha256_hex)
        .ok_or_else(|| ApiError::forbidden("session required"))
}
pub(super) async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
) -> ApiResult {
    let token = current(&headers, user.id)?;
    let data = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT token,created_at,client_ip,expires_at FROM sessions WHERE user_id=?1 AND expires_at>unixepoch() ORDER BY created_at DESC")?;
        let rows = stmt.query_map([user.id], |r| {
            let hash = r.get::<_, String>(0)?;
            Ok(json!({"id":sha256_hex(&hash),"current":hash==token,"created_at":r.get::<_,i64>(1)?,"client_ip":r.get::<_,String>(2)?,"expires_at":r.get::<_,i64>(3)?}))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_value(json!(data))
}
#[derive(Deserialize)]
pub(super) struct Revoke {
    id: String,
}
pub(super) async fn revoke(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
    Json(req): Json<Revoke>,
) -> ApiResult {
    let token = current(&headers, user.id)?;
    let changed = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let others = tx
            .prepare("SELECT token FROM sessions WHERE user_id=?1 AND token<>?2")?
            .query_map(params![user.id, token], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut count = 0;
        for other in others {
            if req.id == "all" || sha256_hex(&other) == req.id {
                count += tx.execute(
                    "DELETE FROM sessions WHERE user_id=?1 AND token=?2",
                    params![user.id, other],
                )?;
                tx.execute(
                    "DELETE FROM pending_mfa WHERE user_id=?1 AND session_hash=?2",
                    params![user.id, other],
                )?;
            }
        }
        tx.commit()?;
        Ok(count)
    })?;
    state.db.log_operation(
        "auth",
        "sessions.revoke",
        &changed.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"count":changed}))
}
