//! Read restricted request details and persist a schedule with its linked targets.
use super::{Revision, ensure_idle};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::schedules::{
    calendar::Calendar, database_targets, http_requests, maintenance, site_targets,
};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SaveScheduleRequest {
    expected: Option<crate::databases::Connection>,
    id: Option<i64>,
    revision: Option<i64>,
    name: String,
    expression: String,
    timezone: String,
    action: String,
    #[serde(default)]
    target: String,
    #[serde(default)]
    retain: i64,
    local_retain: i64,
    #[serde(default)]
    storage_id: i64,
    storage_revision: i64,
    #[serde(default)]
    mirrors: Vec<(i64, i64)>,
    #[serde(default)]
    retries: u8,
    #[serde(default)]
    backup_scope: String,
    #[serde(default)]
    directory_excludes: String,
    #[serde(default)]
    directory_identity: String,
    project_revision: String,
    include_site_databases: bool,
    website_database: Option<Box<crate::backups::website::Link>>,
    #[serde(default)]
    database_name: String,
    #[serde(default)]
    whole_instance: bool,
    #[serde(default)]
    website_id: i64,
    #[serde(default)]
    install_id: i64,
    #[serde(default)]
    website_ids: Vec<i64>,
    #[serde(default)]
    website_group_ids: Vec<i64>,
    #[serde(default)]
    database_targets: Vec<database_targets::Selection>,
    instance_database: Option<Box<database_targets::InstanceSelection>>,
    http_requests: Option<Vec<http_requests::Call>>,
    script: Option<String>,
    notice: Option<crate::notifications::Rule>,
    enabled: bool,
}

fn read_script(state: &AppState, id: i64, revision: i64) -> Result<String, ApiError> {
    let payload = state
        .db
        .with_conn(|c| maintenance::payload(c, id, revision))
        .map_err(|_| ApiError::conflict("schedule changed, refresh the list"))?;
    Ok(maintenance::script(&state.layout, id, &payload)?)
}

pub(super) async fn script(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(req): Query<Revision>,
) -> ApiResult {
    let body = read_script(&state, id, req.revision)?;
    state.db.log_operation(
        "schedule",
        "shell.read",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    let mut response = ok_json(body)?;
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

fn read_requests(
    state: &AppState,
    id: i64,
    revision: i64,
) -> Result<Vec<http_requests::Call>, ApiError> {
    let encrypted = state
        .db
        .with_conn(|conn| http_requests::payload(conn, id, revision))
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    http_requests::open(&state.layout, id, &encrypted).map_err(|err| ApiError {
        status: axum::http::StatusCode::UNPROCESSABLE_ENTITY,
        message: err.to_string(),
    })
}

/// Full request data is returned only on an explicit admin edit/copy.
pub(super) async fn requests(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(req): Query<Revision>,
) -> ApiResult {
    let calls = read_requests(&state, id, req.revision)?;
    state.db.log_operation(
        "schedule",
        "http.read",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    let mut response = ok_json(calls)?;
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

/// A saved schedule first fires in the next minute, so a past slot never runs.
pub(super) async fn create_schedule(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveScheduleRequest>,
) -> ApiResult {
    let name = req.name.trim();
    let expr = req.expression.trim();
    let object = req.action == "object_backup";
    let (scope, target, storage) = if object {
        let scope = req.backup_scope.trim();
        let target = if scope == "panel" {
            "panel"
        } else {
            req.target.trim()
        };
        if !matches!(
            scope,
            "panel"
                | "website"
                | "websites"
                | "database"
                | "databases"
                | "app"
                | "directory"
                | "compose"
        ) || target.is_empty()
            || (scope == "databases"
                && (!matches!(target, "selection" | "instance")
                    || req.website_id != 0
                    || req.install_id != 0
                    || !req.database_name.is_empty()))
            || (scope == "websites"
                && (!matches!(target, "all" | "selection") || req.website_id != 0))
            || (scope == "directory"
                && (target != req.target || req.website_id != 0 || req.install_id != 0))
            || target.len() > if scope == "directory" { 4095 } else { 253 }
            || target.chars().any(char::is_control)
            || req.storage_id < 0
        {
            return Err(ApiError::bad_request("invalid backup policy"));
        }
        if scope == "app"
            && (target.starts_with('.')
                || target.len() > 128
                || !target
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)))
        {
            return Err(ApiError::bad_request("invalid application instance name"));
        }
        (scope, target, req.storage_id)
    } else {
        ("", "", 0)
    };
    if name.is_empty()
        || name.chars().any(char::is_control)
        || name.chars().count() > 100
        || !matches!(
            req.action.as_str(),
            "backup" | "verify" | "object_backup" | "http" | "shell" | "log_cleanup" | "cert_renew"
        )
        || !(0..=365).contains(&req.retain)
    {
        return Err(ApiError::bad_request(
            "Invalid schedule name, action or retention",
        ));
    }
    let timezone = req.timezone;
    Calendar::parse(expr, &timezone)
        .and_then(|calendar| calendar.upcoming(Timestamp::now().as_second(), 1))
        .map_err(|issue| ApiError::bad_request(issue.to_string()))?;
    let database = req.database_name.trim();
    crate::databases::validate_backup_target(scope, database, req.whole_instance)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let rules = crate::backups::directory::exclusions(scope, &req.directory_excludes)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let enabled = req.enabled;
    let project_revision = req.project_revision.as_str();
    if !project_revision.is_empty() || scope == "compose" {
        let valid = match scope {
            "app" => req.install_id > 0,
            "compose" => {
                crate::docker::project_name(target) && req.install_id == 0 && req.website_id == 0
            }
            _ => false,
        };
        if !valid
            || project_revision.len() != 64
            || !project_revision.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(ApiError::bad_request("invalid project backup scope"));
        }
        let paused = !enabled
            && req.id.is_some()
            && state.db.with_conn(|c| {
                Ok(c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM schedules WHERE id=?1 AND revision=?2
                AND backup_scope=?6 AND target=?3 AND install_id=?4 AND project_revision=?5)",
                    params![
                        req.id,
                        req.revision,
                        target,
                        req.install_id,
                        project_revision,
                        scope
                    ],
                    |r| r.get::<_, bool>(0),
                )?)
            })?;
        if !paused {
            let current = if scope == "compose" {
                let _guard = crate::ops::lock_resource("docker").await;
                crate::docker::compose_backup::review(&state, target)
                    .await
                    .map_err(|e| ApiError::bad_request(e.to_string()))?
                    .policy
            } else {
                crate::backups::project_plan(&state, req.install_id, target)
                    .await
                    .map_err(|e| ApiError::bad_request(e.to_string()))?
                    .project_revision
            };
            if current != project_revision {
                return Err(ApiError::bad_request(
                    "deployment changed, review the application mounts again",
                ));
            }
        }
    }
    let identity = if scope == "directory" {
        req.directory_identity.as_str()
    } else {
        ""
    };
    if scope == "directory" {
        // A paused job can keep its original source even when it is offline.
        // Match the revision again in the UPDATE below. Never wait for a
        // filesystem while holding the schedule lock or a write transaction.
        let unchanged = if !enabled && let Some(id) = req.id {
            state.db.with_conn(|c| {
                Ok(c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM schedules WHERE id=?1 AND revision=?2
                      AND backup_scope='directory' AND target=?3 AND directory_identity=?4)",
                    params![id, req.revision, target, identity],
                    |r| r.get::<_, bool>(0),
                )?)
            })?
        } else {
            false
        };
        if !unchanged {
            let (worker, path, expected) = (state.clone(), target.to_owned(), identity.to_owned());
            tokio::task::spawn_blocking(move || {
                crate::backups::directory::confirm(&worker, &path, &expected)
            })
            .await
            .map_err(anyhow::Error::from)?
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        }
    }
    if req.action == "log_cleanup" && req.retain == 0 {
        return Err(ApiError::bad_request("retain at least one day of logs"));
    }
    let retain = if matches!(req.action.as_str(), "backup" | "log_cleanup") || object {
        req.retain
    } else {
        0
    };
    let local_retain = req.local_retain;
    if !(-1..=365).contains(&local_retain)
        || (local_retain >= 0 && (!object || storage <= 0 || (retain > 0 && local_retain > retain)))
    {
        return Err(ApiError::bad_request(
            "separate local retention requires cloud storage and cannot exceed cloud retention",
        ));
    }
    // Resume from the exact stored revision without sending secrets to the list.
    let body = match (req.action.as_str(), req.script, req.id, req.revision) {
        ("shell", Some(body), _, _) => Some(body),
        ("shell", None, Some(id), Some(rev)) => Some(read_script(&state, id, rev)?),
        ("shell", None, _, _) => return Err(ApiError::bad_request("shell script required")),
        (_, None, _, _) => None,
        _ => return Err(ApiError::bad_request("unexpected script")),
    };
    let calls = match (req.action.as_str(), req.http_requests) {
        ("http", Some(calls)) => Some(calls),
        ("http", None) => match (req.id, req.revision) {
            (Some(id), Some(revision)) => Some(read_requests(&state, id, revision)?),
            _ => return Err(ApiError::bad_request("HTTP requests required")),
        },
        (_, None) => None,
        _ => return Err(ApiError::bad_request("unexpected HTTP configuration")),
    };
    let target = if let Some(requests) = &calls {
        http_requests::summary(requests).map_err(|err| ApiError::bad_request(err.to_string()))?
    } else if scope == "website" {
        crate::sites::nginx::normalize_site_domain(target)
            .map_err(|e| ApiError::bad_request(e.to_string()))?
    } else {
        target.to_owned()
    };
    let _lock = crate::ops::lock_resource("schedules").await;
    let id = state.db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let c = &tx;
        // Waiting for retention or another editor can cross a minute boundary.
        let now = Timestamp::now().as_second();
        if let Some(id) = req.id {
            ensure_idle(c, id)?;
        }
        let site_id = if scope == "website" {
            use rusqlite::OptionalExtension;
            let selected = c.query_row(
                "SELECT id FROM websites WHERE primary_domain=?1 AND site_type IN ('static','php')",
                [&target], |r| r.get::<_,i64>(0)
            ).optional()?;
            match selected {
                Some(id) if req.website_id == id => id,
                _ if !enabled && req.id.is_some() => {
                    let unchanged: bool = c.query_row(
                        "SELECT EXISTS(SELECT 1 FROM schedules WHERE id=?1 AND website_id=?2
                          AND backup_scope='website' AND target=?3)",
                        params![req.id,req.website_id,target], |r|r.get(0)
                    )?;
                    anyhow::ensure!(unchanged, "website changed; reload the schedule");
                    req.website_id
                }
                _ => anyhow::bail!("select an existing website with a document root"),
            }
        } else { 0 };
        anyhow::ensure!(req.website_database.is_none() || scope=="website","select a website to include its database");
        let is_instance=scope=="databases" && target=="instance";
        anyhow::ensure!(is_instance==req.instance_database.is_some(), "select a database container");
        let instance=req.instance_database.as_deref().map(|s|s.encode(c,req.id,enabled)).transpose()?;
        let include_site_databases=req.include_site_databases;
        anyhow::ensure!(!include_site_databases || scope=="websites","select a website set to include linked databases");
        let linked=req.website_database.as_deref().map(serde_json::to_string).transpose()?;
        if let Some(link)=&req.website_database{
            let paused_unchanged=!enabled && req.id.is_some() && c.query_row(
                "SELECT EXISTS(SELECT 1 FROM schedules WHERE id=?1 AND website_id=?2 AND website_database=?3)",
                params![req.id, site_id, linked], |r|r.get::<_,bool>(0))?;
            if !paused_unchanged {link.check(c,site_id)?;}
        }
        if let Some(expected) = &req.expected {
            anyhow::ensure!(scope == "database" && matches!(expected.engine.as_str(),"mysql"|"postgres"),
                "database backup requires a MySQL or PostgreSQL profile");
            expected.check_profile(c, &target)?;
            crate::databases::validate_database(&expected.engine, database)?;
        } else if scope == "database" {
            let unchanged: bool = c.query_row(
                "SELECT EXISTS(SELECT 1 FROM schedules WHERE id=?1 AND backup_scope='database'
                    AND target=?2 AND database_name=?3)",
                params![req.id,target,database], |r| r.get(0),
            )?;
            anyhow::ensure!(!enabled && unchanged,"select a SQL connection");
        }
        let install_id = if scope == "app" {
            let exists: bool = c.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_installs WHERE id=?1 AND name=?2 AND deployment='container')",
                params![req.install_id,target], |r| r.get(0)
            )?;
            if !exists {
                let retained: bool = c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM schedules WHERE id=?1 AND backup_scope='app'
                        AND target=?2 AND install_id=?3)",
                    params![req.id,target,req.install_id], |r| r.get(0)
                )?;
                anyhow::ensure!(!enabled && retained, "select a managed application instance");
            }
            req.install_id
        } else { 0 };
        crate::storage::targets::verify(c,storage,req.storage_revision)?;
        let id = if let Some(id) = req.id {
            let changed = c.execute(
                "UPDATE schedules SET name=?1,expression=?2,action=?3,enabled=?4,retain=?5,
                   active_from=?6,target=?7,backup_scope=?8,storage_id=?9,database_name=?10,
                   website_id=?11,install_id=?12,directory_excludes=?13,directory_identity=?14,
                   timezone=?15,project_revision=?16,local_retain=?17,website_database=?18,
                   include_site_databases=?19,instance_database=?20 WHERE id=?21 AND revision=?22",
                params![name, expr, req.action, enabled, retain, now / 60 + 1, target, scope,
                    storage, database, site_id, install_id, rules, identity, timezone,
                    project_revision, local_retain, linked, include_site_databases, instance, id, req.revision],
            )?;
            anyhow::ensure!(changed == 1, "schedule changed or was removed, reload before saving");
            id
        } else {
            c.execute(
                "INSERT INTO schedules(name,expression,action,enabled,retain,active_from,created_at,target,backup_scope,storage_id,database_name,website_id,install_id,directory_excludes,directory_identity,timezone,project_revision,local_retain,website_database,include_site_databases,instance_database) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21)",
                params![name, expr, req.action, enabled, retain, now / 60 + 1, now,target,scope,storage,database,site_id,install_id,rules,identity,timezone,project_revision,local_retain,linked,include_site_databases,instance],
            )?;
            c.last_insert_rowid()
        };
        let mode = if scope == "websites" { target.as_str() } else { "" };
        site_targets::save(c, id, mode, &req.website_ids, &req.website_group_ids)?;
        database_targets::save(c,id,scope=="databases" && !is_instance,&req.database_targets)?;
        http_requests::save(c,&state.layout,id,calls.as_deref())?;
        maintenance::save(c,&state.layout,id,body.as_deref())?;
        anyhow::ensure!(req.mirrors.len() <= 7 && req.retries <= 5 && (storage>0 || (req.mirrors.is_empty() && req.retries==0)), "invalid backup delivery policy");
        c.execute("DELETE FROM schedule_mirrors WHERE schedule_id=?1",[id])?;
        for &(target,revision) in &req.mirrors {
            anyhow::ensure!(target>0 && target!=storage,"invalid mirror");
            crate::storage::targets::verify(c,target,revision)?;
            c.execute("INSERT INTO schedule_mirrors(schedule_id,target_id) VALUES(?1,?2)",params![id,target])?;
        }
        c.execute("INSERT INTO schedule_delivery(schedule_id,retries) VALUES(?1,?2) ON CONFLICT(schedule_id) DO UPDATE SET retries=excluded.retries",params![id,req.retries])?;
        if let Some(rule) = &req.notice {
            rule.apply(c,&state.layout,id)?;
        }
        tx.commit()?;
        Ok(id)
    }).map_err(|error| {
        if error.is::<rusqlite::Error>() {
            ApiError::from(error)
        } else {
            ApiError::bad_request(error.to_string())
        }
    })?;
    state.db.log_operation(
        "schedule",
        if req.id.is_some() { "update" } else { "create" },
        name,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "id": id }))
}
