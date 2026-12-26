//! Distro compatibility inspection and lossless host service adoption endpoints.

use crate::adopt;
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

pub async fn scan_adoptable(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let services = adopt::scan_host_services(&state).await;
    let adopted=state.db.with_conn(|c|{
        let mut stmt=c.prepare("SELECT id,package,name,version,service_unit,binary_path,config_path FROM app_installs WHERE deployment='system' AND adopted=1 ORDER BY id")?;
        let rows=stmt.query_map([],|r|Ok(json!({"id":r.get::<_,i64>(0)?,"package":r.get::<_,String>(1)?,"name":r.get::<_,String>(2)?,
            "version":r.get::<_,String>(3)?,"unit":r.get::<_,String>(4)?,"binary":r.get::<_,String>(5)?,"config":r.get::<_,String>(6)?})))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_value(json!({
        "adopted":adopted,
        "distro": distro::detect(),
        "services": services
    }))
}

#[derive(Deserialize)]
pub struct AdoptServiceRequest {
    package: String,
    systemd_unit: String,
    binary_path: String,
    config_path: String,
    #[serde(default)]
    version: String,
    #[serde(default)]
    name: String,
}

pub async fn adopt_service(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<AdoptServiceRequest>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let id = crate::ops::run_audited(
        &state.db,
        &format!("app:{}", req.package),
        "app",
        "adopt",
        &format!("adopt:{}", req.package),
        &user.username,
        &ip,
        || async {
            let _checkout = crate::catalog::checkout_lock().read().await;
            let mut current = adopt::scan_host_services(&state)
                .await
                .into_iter()
                .find(|svc| {
                    svc.package == req.package
                        && svc.version == req.version
                        && svc.systemd_unit == req.systemd_unit
                        && svc.binary_path == req.binary_path
                        && svc.config_path == req.config_path
                        && !svc.adopted
                })
                .ok_or_else(|| anyhow::anyhow!("service missing or changed; scan again"))?;
            current.systemd_unit = adopt::verify_service_unit(&current.systemd_unit).await?;
            let bundle = if state
                .catalog
                .package_for_install(&current.package, Some("system"))
                .is_ok()
            {
                let catalog = state.catalog.clone();
                let package = current.package.clone();
                let (_, digest) =
                    tokio::task::spawn_blocking(move || catalog.capture_bundle(&package)).await??;
                Some(digest)
            } else {
                None
            };
            adopt::adopt_host_service(&state, &current, &req.name, bundle.as_deref())
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(json!({ "install_id": id, "adopted": true }))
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
