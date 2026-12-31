//! Per-object backup history survives removal of the originating schedule.
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::AdminUser;
use crate::schedules::backup_set;
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Filter {
    status: String,
    search: String,
    offset: u32,
}

pub async fn report(
    State(state): State<AppState>,
    Path((_entrance, task)): Path<(String, i64)>,
    _: AdminUser,
    Query(filter): Query<Filter>,
) -> ApiResult {
    if !matches!(
        filter.status.as_str(),
        "" | "success" | "failed" | "partial" | "running" | "pending"
    ) || filter.search.len() > 253
    {
        return Err(ApiError::bad_request("invalid batch backup filter"));
    }
    let report = state.db.with_conn(|c| {
        let run = c.query_row(
            "SELECT t.status,coalesce(r.schedule_id,0),coalesce(r.schedule_revision,0),
                    m.storage_id,d.name,m.sql_profile
             FROM tasks t LEFT JOIN schedule_runs r ON r.task_id=t.id
             LEFT JOIN manual_backup_sets m ON m.task_id=t.id
             LEFT JOIN backup_targets d ON d.id=m.storage_id AND d.revision=m.storage_revision
             WHERE t.id=?1 AND t.action IN ('website.backup','database.backup')",
            [task],
            |row| Ok((row.get::<_,String>(0)?, row.get::<_,i64>(1)?, row.get::<_,i64>(2)?,
                       row.get::<_,Option<i64>>(3)?, row.get::<_,Option<String>>(4)?,row.get::<_,Option<String>>(5)?)),
        ).optional()?;
        let Some((status, schedule, revision, storage, destination, source)) = run else { return Ok(None) };
        let source_changed = source.as_deref().map(|raw|backup_set::manual::source_changed(c,raw)).transpose()?.unwrap_or(false);
        let manual = storage.map(|id| json!({
            "changed":id!=0 && destination.is_none(),
            "destination":destination,"source_changed":source_changed,
        }));
        let retry = if matches!(status.as_str(),"running"|"success") || source_changed {
            Vec::new()
        } else {
            backup_set::retry_candidates(c, schedule, revision, task)?
        };
        let selection=backup_set::retry_selection(&retry);
        let counts = totals(c, task)?;
        let mut stmt = c.prepare(
            "SELECT x.id,x.website_id,x.target,x.database_name,x.status,x.record_id,x.detail,t.id AS retried_by,
                    json_extract(x.native_archive,'$.instance') AS native_id,
                    json_extract(x.native_archive,'$.revision') AS native_revision,
                    json_extract(x.website_database,'$.profile') AS linked_profile,
                    json_extract(x.website_database,'$.name') AS linked_database,
                    b.id IS NOT NULL AS retained,w.id IS NOT NULL AS active_site,
                    b.storage_id,storage.name AS storage_name,b.sha256,b.filename,
                    b.status AS copy_status,coalesce(b.remote_path<>'',0) AS remote,b.restore_state
             FROM schedule_backup_results x
             LEFT JOIN tasks t ON t.id=x.retried_by
             LEFT JOIN backup_records b ON b.id=x.record_id AND b.website_id=x.website_id
                 AND b.database_name=x.database_name AND b.target_name=x.target AND b.website_database IS x.website_database
                 AND b.scope=CASE WHEN x.website_id>0 THEN 'website' WHEN x.native_archive IS NOT NULL THEN 'native_database' ELSE 'database' END
             LEFT JOIN websites w ON w.id=x.website_id AND w.site_type IN ('static','php')
             LEFT JOIN backup_targets storage ON storage.id=b.storage_id
             WHERE x.task_id=?1 AND (?2='' OR x.status=?2) AND (?3='' OR instr(lower(x.target||' '||x.database_name||' '||
                coalesce(json_extract(x.website_database,'$.profile'),'')||' '||
                coalesce(json_extract(x.website_database,'$.name'),'')),lower(?3))>0)
             ORDER BY x.id LIMIT 51 OFFSET ?4",
        )?;
        let rows = stmt.query_map(
            params![task,filter.status,filter.search.trim(),filter.offset],
            |row| object_result(&state,row,&retry),
        )?;
        let mut rows = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let more = rows.len()>50;
        rows.truncate(50);
        Ok(Some(json!({
            "status":status, "manual":manual, "schedule_id":schedule, "revision":revision,
            "counts":counts, "retry_count":retry.len(),"retry_selection":selection, "rows":rows, "more":more
        })))
    })?;
    ok_value(report.ok_or_else(|| ApiError::not_found("batch backup run not found"))?)
}

fn totals(c: &Connection, task: i64) -> rusqlite::Result<Value> {
    c.query_row(
        "SELECT count(*),count(*) FILTER(WHERE status='success'),count(*) FILTER(WHERE status='partial'),
                count(*) FILTER(WHERE status='failed'),count(*) FILTER(WHERE status='pending'),
                count(*) FILTER(WHERE status='running')
         FROM schedule_backup_results WHERE task_id=?1",
        [task],
        |r| Ok(json!({
            "total":r.get::<_,i64>(0)?,
            "success":r.get::<_,i64>(1)?,
            "partial":r.get::<_,i64>(2)?,
            "failed":r.get::<_,i64>(3)?,
            "pending":r.get::<_,i64>(4)?,
            "running":r.get::<_,i64>(5)?
        })),
    )
}

/// Keep the original task outcome distinct from the current state of its archive.
fn object_result(state: &AppState, row: &Row<'_>, retry: &[i64]) -> rusqlite::Result<Value> {
    let id: i64 = row.get("id")?;
    let website_id: i64 = row.get("website_id")?;
    let scope = if website_id > 0 {
        "website"
    } else if row.get::<_, Option<i64>>("native_id")?.is_some() {
        "native_database"
    } else {
        "database"
    };
    let native = row
        .get::<_, Option<i64>>("native_id")?
        .zip(row.get::<_, Option<String>>("native_revision")?)
        .map(|(instance, revision)| json!({"instance":instance,"revision":revision}));
    let record_id: Option<i64> = row.get("record_id")?;
    let status: Option<String> = row.get("copy_status")?;
    let remote: bool = row.get("remote")?;
    let upload = if status.as_deref() == Some("partial")
        && !remote
        && row.get::<_, String>("restore_state")? != "applying"
    {
        let filename: String = row.get("filename")?;
        let destination: Option<String> = row.get("storage_name")?;
        if destination.is_some()
            && crate::backups::resolve_record_file(state, scope, &filename).is_ok()
        {
            Some(json!({
                "id": record_id,
                "storage_id":row.get::<_,i64>("storage_id")?,
                "storage_name":destination,
                "sha256":row.get::<_,String>("sha256")?,
                "filename":filename
            }))
        } else {
            None
        }
    } else {
        None
    };
    Ok(json!({
        "id":id,
        "retryable":retry.binary_search(&id).is_ok(),
        "website_id":website_id,
        "target":row.get::<_,String>("target")?,
        "database_name":row.get::<_,String>("database_name")?,
        "linked_profile":row.get::<_,Option<String>>("linked_profile")?,
        "linked_database":row.get::<_,Option<String>>("linked_database")?,
        "status":row.get::<_,String>("status")?,
        "detail":row.get::<_,String>("detail")?,
        "native_archive":native,
        "record_id":record_id,
        "filename":row.get::<_,Option<String>>("filename")?,
        "retried_by":row.get::<_,Option<i64>>("retried_by")?,
        "retained":row.get::<_,bool>("retained")?,
        "active_site":row.get::<_,bool>("active_site")?,
        "upload":upload,
        "remote":remote,
        "uploading":status.as_deref()==Some("uploading")
    }))
}
