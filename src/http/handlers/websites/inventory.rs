//! Site inventory, available web servers and FastCGI bindings.
use crate::catalog::fastcgi;
use crate::http::error::{ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser};
use crate::state::AppState;
use axum::extract::State;
use serde_json::{Value, json};

pub(super) async fn list_websites(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult {
    let engines = crate::catalog::web::providers(&state, None, None)?
        .into_iter()
        .map(|e| (e.id, e))
        .collect::<std::collections::HashMap<_, _>>();
    let (runtimes, mut items) = state.db.with_conn(|c| {
        let runtimes = if user.is_admin() { fastcgi::Registry::load(c)? } else { Default::default() };
        let mut stmt = c.prepare(
            "SELECT w.id, w.name, w.primary_domain, w.provider, w.site_type, w.enabled,
                    w.remark, w.spec_json, w.created_at, w.updated_at,
                    COALESCE(a.status, 'draft'), COALESCE(a.config_path, ''),
                    COALESCE(a.last_error, ''), COALESCE(a.applied_at, 0),w.revision,w.custom_config<>'',
                    CASE WHEN ?1 AND w.site_type IN ('static','php') THEN
                        (SELECT COUNT(*) FROM backup_records b WHERE b.scope='website' AND b.website_id=w.id)
                    END, COALESCE(a.certificate_fingerprint,''),w.group_id,w.expires_at,unixepoch(),
                    i.app_name, f.key IS NOT NULL AS favorite
             FROM websites w
             LEFT JOIN website_applications a ON a.website_id = w.id
             LEFT JOIN app_installs i ON i.package=w.provider AND i.deployment='container'
                 AND i.id=json_extract(w.spec_json,'$.provider_install_id')
             LEFT JOIN settings f ON f.key='website.favorite.'||w.id
             ORDER BY favorite DESC, w.id DESC",
        )?;
        let rows = stmt.query_map([user.is_admin()], |r| {
            let spec_raw: String = r.get(7)?;
            let mut spec: Value = serde_json::from_str(&spec_raw).map_err(|err|
                rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(err)))?;
            if let Some(auth) = spec.get_mut("basic_auth").and_then(Value::as_object_mut) {
                let configured = auth
                    .remove("htpasswd_entry")
                    .and_then(|v| v.as_str().map(|s| !s.is_empty()))
                    .unwrap_or(false);
                auth.remove("password");
                auth.insert("configured".into(), json!(configured));
            }
            if let Some(obj)=spec.as_object_mut()
                && let Some(previous)=obj.remove("previous_proxy")
                && user.is_admin()
                && let Some(binding)=previous.get("project").filter(|v|v.is_object()) {
                obj.insert("previous_project".into(),binding.clone());
            }
            if !user.is_admin()
                && let Some(obj) = spec.as_object_mut()
            {
                obj.remove("database");
                obj.remove("project");
                obj.remove("previous_project");
            }
            let site_type: String = r.get(4)?;
            let runtime = spec["php"].as_str().filter(|_| site_type == "php").and_then(|s| runtimes.get(s));
            let pool = spec["fastcgi_pool"].as_str().filter(|s| !s.is_empty());
            let domain: String = r.get(2)?;
            let engine = spec["provider_install_id"].as_i64().and_then(|id| engines.get(&id));
            let listeners = engine.map(|e| e.listeners).unwrap_or_default();
            let site_dir = engine.map(|e| &e.site_dir).unwrap_or(&state.layout.sites_dir);
            let root = spec["root"]
                .as_str()
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|| site_dir.join(crate::sites::nginx::site_folder(&domain)));
            Ok(json!({
                "document_root":root,
                "http_port":listeners.http_port,
                "https_port":listeners.https_port,
                "bind_host":listeners.bind_host,
                "backup_count":r.get::<_,Option<i64>>(16)?,
                "php_install_id":runtime.map(|item| item.install_id), "php_package":runtime.map(|item| &item.package), "php_label":runtime.map(|item| format!("{} {}", item.name, item.version)), "php_pool":pool,
                "certificate_fingerprint": r.get::<_,String>(17)?,
                "group_id": r.get::<_,Option<i64>>(18)?,
                "expires_at": r.get::<_,i64>(19)?,
                "server_time": r.get::<_,i64>(20)?,
                "revision":r.get::<_,i64>(14)?,"custom_config":r.get::<_,bool>(15)?,
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "primary_domain": domain,
                "provider": r.get::<_, String>(3)?,
                "provider_name": r.get::<_, Option<String>>(21)?,
                "favorite": r.get::<_,bool>(22)?,
                "site_type": site_type,
                "enabled": r.get::<_, i64>(5)? != 0,
                "remark": r.get::<_, String>(6)?,
                "spec": spec,
                "created_at": r.get::<_, i64>(8)?,
                "updated_at": r.get::<_, i64>(9)?,
                "apply_status": r.get::<_, String>(10)?,
                "config_path": r.get::<_, String>(11)?,
                "apply_error": r.get::<_, String>(12)?,
                "applied_at": r.get::<_, i64>(13)?
            }))
        })?;
        let items = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((runtimes, items))
    })?;
    if user.is_admin() {
        let sockets: Vec<_> = items
            .iter()
            .enumerate()
            .filter(|(_, item)| item["site_type"] == "php")
            .map(|(index, item)| {
                let spec = &item["spec"];
                let socket = spec["php"].as_str().and_then(|binding| {
                    runtimes
                        .endpoint(&state.layout.root, binding, spec["fastcgi_pool"].as_str())
                        .ok()
                });
                (index, socket)
            })
            .collect();
        let endpoints = sockets
            .iter()
            .filter_map(|(_, socket)| socket.clone())
            .collect();
        let ready = fastcgi::listening(endpoints).await;
        for (index, socket) in sockets {
            items[index]["php_socket_ready"] =
                json!(socket.is_some_and(|endpoint| ready.contains(&endpoint.path)));
        }
    }
    ok_json(items)
}

pub(super) async fn engines(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    ok_value(crate::sites::engine::inventory(&state).await?)
}

pub(super) async fn php_runtimes(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    ok_json(fastcgi::options(&state).await?)
}
