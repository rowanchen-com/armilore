//! Object backup records and their download, retrieval, restore and deletion endpoints.
mod local;
use crate::backups;
use crate::backups::jobs::{CreateObjectBackupRequest, Job, RestoreRequest, StoredCopyRequest};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
pub use local::{download_record, verify_local};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub struct DirectoryRequest {
    path: String,
}

#[derive(Deserialize)]
pub struct ComposeRequest {
    name: String,
}

pub(crate) async fn backup_set(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<crate::schedules::backup_set::manual::Request>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let task = tokio::task::spawn_blocking(move || req.submit(state, user.username, ip))
        .await
        .map_err(anyhow::Error::from)?
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    ok_value(json!({"task_id":task}))
}

pub async fn compose_names(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    ok_json(crate::docker::compose_backup::names(&state).await?)
}

pub async fn compose_plan(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<ComposeRequest>,
) -> ApiResult {
    let view = backups::compose::preview(&state, &req.name)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(view)
}

pub async fn directory_plan(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<DirectoryRequest>,
) -> ApiResult {
    let revision = tokio::task::spawn_blocking(move || backups::directory::plan(&state, &req.path))
        .await
        .map_err(anyhow::Error::from)?
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    ok_value(json!({"identity":revision}))
}

// Path checks can touch a mounted filesystem. Keep them off the HTTP worker.
pub(super) async fn queue(job: Job, state: AppState, actor: String, ip: String) -> ApiResult {
    let task = tokio::task::spawn_blocking(move || job.submit(state, actor, ip))
        .await
        .map_err(anyhow::Error::from)?
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    ok_value(json!({"task_id":task}))
}

pub async fn create_record(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateObjectBackupRequest>,
) -> ApiResult {
    queue(Job::Create(req), state, user.username, client_ip(&headers)).await
}

pub async fn review_database_removal(
    State(state): State<AppState>,
    _: AdminUser,
    Json(target): Json<backups::RemovalTarget>,
) -> ApiResult {
    let review = target
        .review(&state)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(review)
}

pub async fn remove_database(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(request): Json<backups::Removal>,
) -> ApiResult {
    request
        .check(&state)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    queue(
        Job::RemoveDatabase(Box::new(request)),
        state,
        user.username,
        client_ip(&headers),
    )
    .await
}

pub async fn app_plan(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let plan = backups::restore::app_plan(&state, id)
        .await
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    ok_value(plan)
}

/// Read-only. No archive is retrieved and no database is created during inspection.
pub async fn database_plan(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let plan = backups::RestorePlan::load(&state, id)
        .await
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    ok_json(plan)
}

pub(crate) async fn instance_plan(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
    Json(selection): Json<backups::restore::instance::Selection>,
) -> ApiResult {
    let plan = selection
        .review(&state, id)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_json(plan)
}

pub(crate) async fn restore_instance(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(request): Json<backups::restore::instance::Request>,
) -> ApiResult {
    queue(
        Job::InstanceRestore(id, request),
        state,
        user.username,
        client_ip(&headers),
    )
    .await
}

pub async fn restore_record(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<RestoreRequest>,
) -> ApiResult {
    req.preview_destination(&state)
        .await
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    queue(
        Job::Restore(id, req),
        state,
        user.username,
        client_ip(&headers),
    )
    .await
}

pub async fn retrieve_record(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    queue(Job::Retrieve(id), state, user.username, client_ip(&headers)).await
}

pub async fn retry_upload(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<StoredCopyRequest>,
) -> ApiResult {
    queue(
        Job::Upload(id, req),
        state,
        user.username,
        client_ip(&headers),
    )
    .await
}

pub async fn verify_remote(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<StoredCopyRequest>,
) -> ApiResult {
    queue(
        Job::VerifyRemote(id, req),
        state,
        user.username,
        client_ip(&headers),
    )
    .await
}

pub async fn release_local(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<StoredCopyRequest>,
) -> ApiResult {
    queue(
        Job::ReleaseLocal(id, req),
        state,
        user.username,
        client_ip(&headers),
    )
    .await
}

#[derive(Deserialize)]
pub struct RecordQuery {
    record_id: Option<i64>,
    before: Option<i64>,
    limit: Option<u16>,
    scope: Option<String>,
    target_name: Option<String>,
    database_name: Option<String>,
    filename: Option<String>,
    website_id: Option<i64>,
    install_id: Option<i64>,
}

#[derive(serde::Serialize)]
struct BackupRecord {
    id: i64,
    scope: String,
    target_name: String,
    filename: String,
    remote_path: String,
    remote_checked_at: i64,
    remote_check_ok: bool,
    remote_check_task: Option<i64>,
    local_released_at: i64,
    local: bool,
    revision: Option<String>,
    size: i64,
    sha256: String,
    status: String,
    error: String,
    created_at: i64,
    storage_id: i64,
    storage_name: String,
    has_storage: bool,
    current_domain: Option<String>,
    website_id: i64,
    website_root: Option<String>,
    site_unavailable: bool,
    linked_database: Option<String>,
    linked_profile: Option<String>,
    binding_changed: bool,
    needs_maintenance: bool,
    safety_combined: bool,
    app_root: Option<String>,
    app_unavailable: bool,
    rollback_install_id: Option<i64>,
    app_install_id: Option<i64>,
    instance_install_id: Option<i64>,
    instance_source: Option<backups::sql_batch::Source>,
    instance_restore_instance: Option<backups::sql_batch::Source>,
    app_package: Option<String>,
    upgrade_tag: Option<String>,
    upgrade_image: Option<String>,
    external_sources: i64,
    project_backup: bool,
    resume_failed: bool,
    resume_task_id: Option<i64>,
    app_version: String,
    database_name: String,
    active_task: Option<i64>,
    import_task_id: Option<i64>,
    restore_task_id: Option<i64>,
    restore_task_status: Option<String>,
    restore_state: String,
    restored_directory: String,
    instance_restore_target: Option<String>,
    directory_excludes: String,
    directory_identity: String,
    restore_error: String,
    restore_time: i64,
    safety_id: i64,
    safety_sha256: Option<String>,
    protected: bool,
}

fn parse_instance_source(value: &str) -> Option<backups::sql_batch::Source> {
    let source = serde_json::from_str(value).ok()?;
    matches!(source, backups::sql_batch::Source::Instance { .. }).then_some(source)
}

fn read_record(
    sites_dir: Option<&std::path::Path>,
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<BackupRecord> {
    let scope: String = row.get("scope")?;
    let source: String = row.get("source_ref")?;
    let instance_source = if scope == "instance_database" {
        parse_instance_source(&source)
    } else {
        None
    };
    let filename: String = row.get("filename")?;
    let current_domain: Option<String> = row.get("current_domain")?;
    let site_root = current_domain.as_deref().and_then(|name| {
        let raw = row.get_ref("spec_json").ok()?.as_str().ok()?;
        let spec: serde_json::Value = serde_json::from_str(raw).ok()?;
        crate::sites::nginx::resolve_docroot(
            spec["root"].as_str(),
            &sites_dir?.join(crate::sites::nginx::site_folder(name)),
        )
        .ok()
    });
    let site_unavailable = scope == "website"
        && (matches!(
            row.get::<_, Option<String>>("site_type")?.as_deref(),
            Some("proxy" | "stream")
        ) || site_root
            .as_deref()
            .is_none_or(|root| root != std::path::Path::new(&source)));
    Ok(BackupRecord {
        website_root: (scope == "website").then(|| source.clone()),
        app_root: (scope == "app").then_some(source),
        id: row.get("id")?,
        scope,
        target_name: row.get("target_name")?,
        filename,
        remote_path: row.get("remote_path")?,
        remote_checked_at: row.get("remote_checked_at")?,
        remote_check_ok: row.get("remote_check_ok")?,
        remote_check_task: row.get("remote_check_task")?,
        local_released_at: row.get("local_released_at")?,
        local: false,
        revision: None,
        size: row.get("size")?,
        sha256: row.get("sha256")?,
        status: row.get("status")?,
        error: row.get("error")?,
        created_at: row.get("created_at")?,
        storage_id: row.get("storage_id")?,
        storage_name: row.get("storage_name")?,
        has_storage: row.get("has_storage")?,
        current_domain,
        website_id: row.get("website_id")?,
        site_unavailable,
        linked_database: row.get("linked_database")?,
        linked_profile: row.get("linked_profile")?,
        binding_changed: row.get("binding_changed")?,
        needs_maintenance: row.get("needs_maintenance")?,
        safety_combined: row.get("safety_combined")?,
        app_unavailable: row.get("app_unavailable")?,
        rollback_install_id: row.get("rollback_install_id")?,
        app_install_id: row.get("app_install_id")?,
        instance_install_id: row.get("instance_install_id")?,
        instance_source,
        instance_restore_instance: row
            .get::<_, Option<String>>("instance_restore_instance")?
            .as_deref()
            .and_then(parse_instance_source),
        app_package: row.get("app_package")?,
        upgrade_tag: row.get("upgrade_tag")?,
        upgrade_image: row.get("upgrade_image")?,
        external_sources: row.get("external_sources")?,
        project_backup: row.get("project_backup")?,
        resume_failed: row.get("resume_failed")?,
        resume_task_id: row.get("resume_task_id")?,
        app_version: row.get("app_version")?,
        database_name: row.get("database_name")?,
        active_task: row.get("active_task")?,
        import_task_id: row.get("import_task_id")?,
        restore_task_id: row.get("restore_task_id")?,
        restore_task_status: row.get("restore_task_status")?,
        restore_state: row.get("restore_state")?,
        restored_directory: row.get("restored_directory")?,
        instance_restore_target: row.get("instance_restore_target")?,
        directory_excludes: row.get("directory_excludes")?,
        directory_identity: row.get("directory_identity")?,
        restore_error: row.get("restore_error")?,
        restore_time: row.get("restore_time")?,
        safety_id: row.get("safety_id")?,
        safety_sha256: row.get("safety_sha256")?,
        protected: row.get("protected")?,
    })
}

pub async fn list_records(
    State(state): State<AppState>,
    _: AdminUser,
    axum::extract::Query(query): axum::extract::Query<RecordQuery>,
) -> ApiResult {
    let limit = query.limit.unwrap_or(200).clamp(1, 200);
    let before = query.before.unwrap_or(i64::MAX);
    let website = query.website_id;
    if website.is_some_and(|id| id <= 0 || query.scope.as_deref() != Some("website")) {
        return Err(ApiError::bad_request("invalid website filter"));
    }
    // Keep the target predicates before the keyset limit. All user values
    // remain bound parameters, including the database and domain selectors.
    let mut bindings = vec![rusqlite::types::Value::from(before)];
    let mut filter = String::new();
    if let Some(id) = query.record_id {
        if id <= 0 {
            return Err(ApiError::bad_request("invalid backup record"));
        }
        filter.push_str(" AND r.id=?");
        bindings.push(id.into());
    }
    if let Some(id) = query.install_id {
        match query.scope.as_deref() {
            Some("instance_database") if id > 0 => {
                filter.push_str(" AND r.scope='instance_database' AND r.install_id=?");
                bindings.push(id.into());
            }
            Some("app") if id > 0 => {
                filter.push_str(" AND r.scope='app' AND r.install_id=?");
                bindings.push(id.into());
            }
            _ => return Err(ApiError::bad_request("invalid app filter")),
        }
    } else if let Some(id) = website {
        filter.push_str(" AND r.scope='website' AND r.website_id=?");
        bindings.push(id.into());
    } else if let Some(scope) = query.scope {
        filter.push_str(" AND r.scope=?");
        bindings.push(scope.into());
    }
    if let Some(name) = query.target_name {
        filter.push_str(" AND r.target_name=?");
        bindings.push(name.into());
    }
    if let Some(database) = query.database_name {
        filter.push_str(" AND r.database_name=?");
        bindings.push(database.into());
    }
    if let Some(filename) = query.filename.filter(|name| !name.is_empty()) {
        filter.push_str(" AND instr(lower(r.filename), lower(?)) > 0");
        bindings.push(filename.into());
    }
    bindings.push(i64::from(limit).into());
    let items = tokio::task::spawn_blocking(move || load_records(&state, &filter, bindings))
        .await
        .map_err(anyhow::Error::from)??;
    ok_json(items)
}

fn load_records(
    state: &AppState,
    filter: &str,
    bindings: Vec<rusqlite::types::Value>,
) -> anyhow::Result<Vec<BackupRecord>> {
    // Resolve providers before borrowing SQLite. If the mount cannot be
    // verified, keep other backups visible and disable website restores.
    let sites_dir = crate::catalog::web::shared_site_dir(state).ok();
    let mut items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(&format!(
            "SELECT r.id, r.scope, r.target_name, r.storage_id, COALESCE(t.name, 'Local') AS storage_name,
                    r.filename, r.remote_path,r.remote_checked_at,r.remote_check_ok,r.remote_check_task,r.local_released_at, r.size, r.sha256, r.status, r.error, r.created_at,
                    r.restore_state,r.restore_error,r.restore_time,r.restored_directory,r.instance_restore_target,r.directory_excludes,r.directory_identity, COALESCE(s.id,0) AS safety_id,s.sha256 AS safety_sha256,
                    json_extract(r.website_database,'$.name') AS linked_database,
                    json_extract(r.website_database,'$.profile') AS linked_profile,
                    r.website_database IS NOT NULL AND (
                      json_extract(w.spec_json,'$.database.profile') IS NOT json_extract(r.website_database,'$.profile')
                      OR json_extract(w.spec_json,'$.database.name') IS NOT json_extract(r.website_database,'$.name')
                    ) AS binding_changed,
                    r.website_database IS NOT NULL AND COALESCE(w.enabled,0)
                      AND NOT COALESCE(json_extract(w.spec_json,'$.maintenance.enabled'),0) AS needs_maintenance,
                    s.website_database IS NOT NULL AS safety_combined,
                    EXISTS(SELECT 1 FROM backup_records x WHERE x.safety_id=r.id AND x.restore_state IN ('applying','failed','interrupted')) AS protected,r.database_name,
                    w.primary_domain AS current_domain,r.source_ref,w.spec_json,w.site_type,r.website_id,t.id IS NOT NULL AS has_storage,
                    (SELECT b.task_id FROM backup_task_records b JOIN tasks j ON j.id=b.task_id
                     WHERE b.record_id=r.id AND j.status='running' ORDER BY b.task_id DESC LIMIT 1) AS active_task,
                    CASE WHEN r.scope='app' THEN (
                        SELECT b.task_id FROM backup_task_records b JOIN tasks j ON j.id=b.task_id
                        WHERE b.record_id=r.id AND j.action='backup.import_app' ORDER BY b.task_id DESC LIMIT 1
                    ) END AS import_task_id,
                    r.resume_failed, CASE WHEN r.resume_failed THEN (
                        SELECT b.task_id FROM backup_task_records b JOIN tasks j ON j.id=b.task_id
                        WHERE b.record_id=r.id AND j.action IN ('backup.create','object_backup')
                        ORDER BY b.task_id LIMIT 1
                    ) END AS resume_task_id,
                    last_restore.id AS restore_task_id, last_restore.status AS restore_task_status,
                    CASE WHEN r.scope='instance_database' THEN (
                        SELECT a.id FROM app_installs a WHERE a.id=r.install_id AND a.name=r.target_name AND a.version=r.app_version
                          AND a.package=json_extract(r.source_ref,'$.package') AND a.installed_at=json_extract(r.source_ref,'$.installed_at')
                          AND a.deployment='container'
                    ) END AS instance_install_id,
                    r.instance_restore_instance,
                    app.id AS app_install_id, app.package AS app_package,
                    json_extract(CASE WHEN json_valid(r.app_settings) THEN r.app_settings END,'$.upgrade.tag') AS upgrade_tag,
                    json_extract(CASE WHEN json_valid(r.app_settings) THEN r.app_settings END,'$.upgrade.image_id') AS upgrade_image,
                    COALESCE(json_array_length(CASE WHEN json_valid(r.app_settings) THEN r.app_settings END,'$.upgrade.extras'),0) AS external_sources,r.project_revision<>'' AS project_backup,
                    CASE WHEN r.status='success'
                         AND json_extract(CASE WHEN json_valid(previous.value) THEN previous.value END,'$.backup_record')=r.id
                      THEN app.id END AS rollback_install_id,
                    r.app_version,r.scope='app' AND (app.id IS NULL OR r.app_version<>app.version) AS app_unavailable
             FROM backup_records r
             LEFT JOIN backup_records s ON s.id=r.safety_id AND s.scope=r.scope AND s.database_name=r.database_name
                 AND s.website_id=r.website_id AND s.install_id=r.install_id
                 AND (r.scope='website' OR s.target_name=r.target_name)
             LEFT JOIN websites w ON r.scope='website' AND w.id=r.website_id
             LEFT JOIN app_installs app ON r.scope='app' AND app.name=r.target_name
                 AND r.install_id=app.id AND app.deployment='container'
             LEFT JOIN settings previous ON previous.key='previous_config:'||app.id
             LEFT JOIN backup_targets t ON t.id = r.storage_id
             LEFT JOIN tasks last_restore ON last_restore.id=(
                 SELECT link.task_id FROM backup_task_records link JOIN tasks job ON job.id=link.task_id
                 WHERE link.record_id=r.id AND job.action='backup.restore'
                 ORDER BY link.task_id DESC LIMIT 1)
             WHERE r.id<?{filter} ORDER BY r.id DESC LIMIT ?",
        ))?;
        let rows = stmt.query_map(rusqlite::params_from_iter(bindings), |row| read_record(sites_dir.as_deref(),row))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    // Network mounts can stall. Never hold the SQLite connection during stat.
    for item in &mut items {
        if let Ok(path) = backups::record_path(state, &item.scope, &item.filename)
            && let Ok(meta) = path.symlink_metadata()
            && meta.is_file()
        {
            item.local = true;
            item.revision = Some(crate::ops::file_revision(&meta)?);
        }
    }
    Ok(items)
}

pub async fn delete_record(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let _lease = crate::ops::lock_resource("backup").await;
        let filename = backups::retention::remove(&state, id, false)
            .await
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        state.db.log_operation(
            "backup",
            "delete",
            &filename,
            &user.username,
            &client_ip(&headers),
            "success",
        );
        ok_value(json!({ "deleted": id }))
    })
    .await
}
