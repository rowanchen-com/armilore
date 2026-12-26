//! Distro information and previously registered services.

use crate::distro;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

pub async fn distro_info(_: AdminUser) -> ApiResult {
    ok_json(distro::detect())
}

pub async fn registered_services(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let adopted=state.db.with_conn(|c|{
        let mut stmt=c.prepare("SELECT id,package,name,version,service_unit,binary_path,config_path FROM app_installs WHERE deployment='system' AND adopted=1 ORDER BY id")?;
        let rows=stmt.query_map([],|r|Ok(json!({"id":r.get::<_,i64>(0)?,"package":r.get::<_,String>(1)?,"name":r.get::<_,String>(2)?,
            "version":r.get::<_,String>(3)?,"unit":r.get::<_,String>(4)?,"binary":r.get::<_,String>(5)?,"config":r.get::<_,String>(6)?})))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_value(json!({
        "adopted":adopted,
        "distro": distro::detect(),
    }))
}

#[derive(Deserialize)]
pub struct DetachRequest {
    name: String,
}

pub async fn detach_service(
    State(state): State<AppState>,
    axum::extract::Path((_entrance, id)): axum::extract::Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<DetachRequest>,
) -> ApiResult {
    if !state.full_host_access {
        return Err(ApiError::forbidden("Linux host required"));
    }
    let package:String=state.db.with_conn(|c|Ok(c.query_row(
        "SELECT package FROM app_installs WHERE id=?1 AND name=?2 AND deployment='system' AND adopted=1",
        rusqlite::params![id,req.name],|r|r.get(0))?))?;
    crate::ops::run_audited(
        &state.db,
        &format!("app:{package}"),
        "app",
        "detach",
        &req.name,
        &user.username,
        &client_ip(&headers),
        || async {
            state.catalog.detach_instance(id, &req.name)?;
            state.catalog.invalidate_cache();
            Ok(())
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({"detached":id}))
}
