//! Schedule summaries and next run times without request credentials.
use crate::http::error::{ApiResult, ok_json};
use crate::http::extract::AdminUser;
use crate::schedules::{calendar::Calendar, database_targets, site_targets};
use crate::state::AppState;
use axum::extract::State;
use jiff::Timestamp;
use serde_json::json;

/// Each schedule with its next run (if enabled) and its most recent task.
pub(super) async fn list_schedules(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let now = Timestamp::now().as_second();
    let items = state.db.with_conn(|c| {
        let selections = site_targets::selections(c)?;
        let databases = database_targets::selections(c)?;
        let instance = database_targets::instance_selections(c)?;
        let mut stmt = c.prepare(
            "SELECT s.id,s.name,s.expression,s.action,s.target,s.enabled,s.retain,s.created_at,
                    t.id,t.status,t.created_at,s.revision,s.backup_scope,s.storage_id,
                    s.database_name,s.website_id,
                    s.action='object_backup' AND s.backup_scope='website' AND w.id IS NULL,
                    s.active_from,p.engine,p.host,p.port,p.username,
                    s.install_id AS selected_install_id,
                    s.backup_scope='app' AND app.id IS NULL AS app_missing,s.directory_excludes,s.directory_identity,s.timezone,s.project_revision,s.website_database,s.include_site_databases,
                    s.website_database IS NOT NULL AND (
                      json_extract(w.spec_json,'$.database.profile') IS NOT json_extract(s.website_database,'$.profile')
                      OR json_extract(w.spec_json,'$.database.name') IS NOT json_extract(s.website_database,'$.name')
                    ) AS website_database_changed,
                    n.mode AS notice_mode,n.threshold,n.streak,n.channel_id,nc.name AS channel_name,nc.revision AS channel_revision,
                    (SELECT count(*) FROM notification_deliveries d WHERE d.schedule_id=s.id AND d.state='failed') AS notice_errors,s.local_retain,
                    (SELECT json_group_array(target_id) FROM schedule_mirrors WHERE schedule_id=s.id) AS mirrors,
                    coalesce((SELECT retries FROM schedule_delivery WHERE schedule_id=s.id),0) AS retries
             FROM schedules s
             LEFT JOIN schedule_notices n ON n.schedule_id=s.id
             LEFT JOIN notification_channels nc ON nc.id=n.channel_id
             LEFT JOIN app_installs app ON s.backup_scope='app' AND s.target=app.name
               AND s.install_id=app.id AND app.deployment='container'
             LEFT JOIN database_profiles p ON s.backup_scope='database' AND s.target=p.name
             LEFT JOIN websites w ON s.action='object_backup' AND s.backup_scope='website'
                AND s.website_id=w.id AND w.primary_domain=s.target AND w.site_type IN ('static','php')
             LEFT JOIN tasks t ON t.id=(SELECT max(task_id) FROM schedule_runs WHERE schedule_id=s.id)
             ORDER BY s.id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let id = r.get::<_, i64>(0)?;
            let expr: String = r.get(2)?;
            let enabled: bool = r.get(5)?;
            let website_missing: bool = r.get(16)?;
            let app_missing: bool = r.get("app_missing")?;
            let first = r.get::<_, i64>(17)?.saturating_mul(60).saturating_sub(1);
            let timezone: String = r.get("timezone")?;
            let calendar = Calendar::parse(&expr, &timezone);
            let next = calendar.and_then(|calendar| {
                if enabled && !website_missing && !app_missing {
                    Ok(calendar.upcoming(now.max(first), 1)?.first().copied())
                } else {
                    Ok(None)
                }
            });
            let (next, issue) = match next {
                Ok(next) => (next, None),
                Err(issue) => (None, Some(issue)),
            };
            let scope: String = r.get(12)?;
            let database: String = r.get(14)?;
            let expected = if let Some(engine) = r.get::<_,Option<String>>(18)? {
                Some(crate::databases::Connection {
                    engine, host:r.get(19)?, port:r.get(20)?,username:r.get(21)?,
                })
            } else {
                None
            };
            let column=r.as_ref().column_index("website_database")?;
            let link=r.get::<_,Option<String>>(column)?.map(|json| {
                serde_json::from_str::<crate::backups::website::Link>(&json).map_err(|err|rusqlite::Error::FromSqlConversionFailure(
                    column,rusqlite::types::Type::Text,Box::new(err)))
            }).transpose()?;
            let notice = if let Some(mode)=r.get::<_,Option<String>>("notice_mode")? {
                Some(json!({"mode":mode,"channel_id":r.get::<_,i64>("channel_id")?,
                    "threshold":r.get::<_,i64>("threshold")?, "revision":r.get::<_,i64>("channel_revision")?,
                    "name":r.get::<_,String>("channel_name")?,"streak":r.get::<_,i64>("streak")?}))
            } else {None};
            Ok(json!({
                "id": id,
                "notice":notice,
                "notice_errors":r.get::<_,i64>("notice_errors")?,
                "whole_instance": scope=="database" && database.is_empty(),
                "expected": expected,
                "selection": selections.get(&id),
                "database_targets": databases.get(&id),
                "instance_database": instance.get(&id).map(|(selection,_)|selection),
                "instance_changed":instance.get(&id).is_some_and(|(_,changed)|*changed),
                "name": r.get::<_, String>(1)?,
                "expression": expr,
                "timezone": timezone,
                "timing_error": issue,
                "action": r.get::<_, String>(3)?,
                "target": r.get::<_, String>(4)?,
                "enabled": enabled,
                "website_missing":website_missing,
                "website_database":link,
                "include_site_databases":r.get::<_,bool>("include_site_databases")?,
                "website_database_changed":r.get::<_,bool>("website_database_changed")?,
                "app_missing":app_missing,
                "project_revision":r.get::<_,String>("project_revision")?,
                "directory_excludes":r.get::<_,String>("directory_excludes")?,
                "directory_identity":r.get::<_,String>("directory_identity")?,
                "install_id":r.get::<_,i64>("selected_install_id")?,
                "retain": r.get::<_, i64>(6)?,
                "local_retain": r.get::<_,i64>("local_retain")?,
                "created_at": r.get::<_, i64>(7)?,
                "next": next,
                "last_id": r.get::<_, Option<i64>>(8)?,
                "last_status": r.get::<_, Option<String>>(9)?,
                "last_run": r.get::<_, Option<i64>>(10)?,
                "revision": r.get::<_, i64>(11)?,
                "backup_scope": scope,
                "storage_id": r.get::<_, i64>(13)?,
                "mirrors": serde_json::from_str::<Vec<i64>>(&r.get::<_,String>("mirrors")?).unwrap_or_default(),
                "retries": r.get::<_,i64>("retries")?,
                "database_name": database,
                "website_id": r.get::<_, i64>(15)?
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(items)
}
