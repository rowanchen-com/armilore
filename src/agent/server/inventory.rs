//! Whitelisted projections for panel resources on a remote node.
//! Keep credentials, scripts, configuration and log output out of list responses.
use anyhow::{Result, ensure};
use rusqlite::{Connection, Row, params_from_iter, types::Value as Param};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Websites,
    Databases,
    Backups,
    Apps,
    Runtimes,
    Schedules,
    Tasks,
}

#[derive(Deserialize)]
struct Query {
    kind: Kind,
    page: Option<u32>,
    page_size: Option<u32>,
    #[serde(default)]
    search: String,
    #[serde(default)]
    actions: Vec<String>,
    #[serde(default)]
    status: String,
    schedule_id: Option<i64>,
}

struct View {
    columns: &'static str,
    source: &'static str,
    search: &'static str,
    order: &'static str,
    row: fn(&Row<'_>) -> rusqlite::Result<Value>,
}

impl Kind {
    fn view(self) -> View {
        match self {
            Self::Websites => View {
                columns: "id,name,primary_domain,provider,site_type,enabled,updated_at",
                source: "websites",
                search: "name||' '||primary_domain||' '||provider||' '||site_type",
                order: "updated_at DESC,id DESC",
                row: |r| {
                    Ok(json!({
                        "id":r.get::<_,i64>(0)?, "name":r.get::<_,String>(1)?,
                        "domain":r.get::<_,String>(2)?, "provider":r.get::<_,String>(3)?,
                        "site_type":r.get::<_,String>(4)?, "enabled":r.get::<_,bool>(5)?,
                        "updated_at":r.get::<_,i64>(6)?,
                    }))
                },
            },
            Self::Databases => View {
                columns: "name,engine,host,port,username,created_at",
                source: "database_profiles",
                search: "name||' '||engine||' '||host||':'||port||' '||username",
                order: "created_at DESC,name",
                row: |r| {
                    Ok(json!({
                        "name":r.get::<_,String>(0)?, "engine":r.get::<_,String>(1)?,
                        "host":r.get::<_,String>(2)?, "port":r.get::<_,i64>(3)?,
                        "username":r.get::<_,String>(4)?, "created_at":r.get::<_,i64>(5)?,
                    }))
                },
            },
            Self::Backups => View {
                columns: "id,scope,target_name,filename,size,status,created_at",
                source: "backup_records",
                search: "scope||' '||target_name||' '||filename",
                order: "created_at DESC,id DESC",
                row: |r| {
                    Ok(json!({
                        "id":r.get::<_,i64>(0)?, "scope":r.get::<_,String>(1)?,
                        "target":r.get::<_,String>(2)?, "filename":r.get::<_,String>(3)?,
                        "size":r.get::<_,i64>(4)?, "status":r.get::<_,String>(5)?,
                        "created_at":r.get::<_,i64>(6)?,
                    }))
                },
            },
            Self::Apps | Self::Runtimes => View {
                columns: "id,package,name,version,service_status,last_probed_at,installed_at",
                source: "app_installs",
                search: "package||' '||name||' '||version",
                order: "installed_at DESC,id DESC",
                row: |r| {
                    let checked = r.get::<_, i64>(5)?;
                    let status =
                        crate::catalog::probe::visible_status(&r.get::<_, String>(4)?, checked);
                    Ok(json!({
                        "id":r.get::<_,i64>(0)?, "package":r.get::<_,String>(1)?,
                        "name":r.get::<_,String>(2)?, "version":r.get::<_,String>(3)?,
                        "service_status":status, "last_probed_at":checked,
                        "installed_at":r.get::<_,i64>(6)?,
                    }))
                },
            },
            Self::Schedules => View {
                columns: "id,name,expression,timezone,action,enabled,created_at",
                source: "schedules",
                search: "name||' '||expression||' '||timezone||' '||action",
                order: "created_at DESC,id DESC",
                row: |r| {
                    Ok(json!({
                        "id":r.get::<_,i64>(0)?, "name":r.get::<_,String>(1)?,
                        "expression":r.get::<_,String>(2)?, "timezone":r.get::<_,String>(3)?,
                        "action":r.get::<_,String>(4)?, "enabled":r.get::<_,bool>(5)?,
                        "created_at":r.get::<_,i64>(6)?,
                    }))
                },
            },
            Self::Tasks => View {
                columns: "id,package,action,target,status,created_at,finished_at",
                source: "tasks",
                search: "'#'||id||' '||package||' '||target||' '||action",
                order: "(status='running') DESC,finished_at DESC,id DESC",
                row: |r| {
                    Ok(json!({
                        "id":r.get::<_,i64>(0)?, "package":r.get::<_,String>(1)?,
                        "action":r.get::<_,String>(2)?, "target":r.get::<_,String>(3)?,
                        "status":r.get::<_,String>(4)?, "created_at":r.get::<_,i64>(5)?,
                        "finished_at":r.get::<_,Option<i64>>(6)?,
                    }))
                },
            },
        }
    }
}

// Count and page run on the same read snapshot. Only the enum selects SQL fragments.
pub(super) fn list(conn: &Connection, params: Value) -> Result<Value> {
    let q: Query = serde_json::from_value(params)?;
    let view = q.kind.view();
    let size = i64::from(q.page_size.unwrap_or(20));
    ensure!(matches!(size, 20 | 50 | 100), "invalid inventory page size");
    let mut args = Vec::<Param>::new();
    let mut filters = Vec::new();
    if q.kind == Kind::Runtimes {
        filters.push("app_group IN ('runtime','language')".to_owned());
    }
    if let Some(id) = q.schedule_id {
        ensure!(
            q.kind == Kind::Tasks && id > 0,
            "invalid schedule history request"
        );
        filters.push("id IN (SELECT task_id FROM schedule_runs WHERE schedule_id=?)".to_owned());
        args.push(id.into());
    }
    if !q.status.is_empty() {
        ensure!(
            matches!(q.kind, Kind::Tasks | Kind::Backups),
            "unsupported status filter"
        );
        filters.push("status=?".to_owned());
        args.push(q.status.into());
    }
    let search = q.search.trim();
    if !search.is_empty() {
        let text = format!("instr(lower({}),lower(?))>0", view.search);
        args.push(search.to_owned().into());
        if q.kind == Kind::Tasks && !q.actions.is_empty() {
            filters.push(format!(
                "({text} OR action IN (SELECT value FROM json_each(?)))"
            ));
            args.push(serde_json::to_string(&q.actions)?.into());
        } else {
            filters.push(text);
        }
    }
    let mut source = view.source.to_owned();
    if !filters.is_empty() {
        source.push_str(" WHERE ");
        source.push_str(&filters.join(" AND "));
    }
    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM {source}"),
        params_from_iter(&args),
        |r| r.get(0),
    )?;
    let last = (total.saturating_sub(1) / size + 1).max(1);
    let page = i64::from(q.page.unwrap_or(1)).clamp(1, last);
    // Use the two partial task indexes. Sort only running jobs and the prefix of
    // finished jobs that could reach this page, never the entire task history.
    let page_source = if q.kind == Kind::Tasks {
        args.push((page * size).into());
        format!(
            "tasks WHERE id IN (
            WITH candidates AS NOT MATERIALIZED (
                SELECT id,status,finished_at FROM {source}
            ), recent AS (
                SELECT id FROM candidates WHERE status<>'running'
                ORDER BY finished_at DESC,id DESC LIMIT ?
            )
            SELECT id FROM candidates WHERE status='running' UNION ALL SELECT id FROM recent
        )"
        )
    } else {
        source
    };
    args.extend([Param::Integer(size), Param::Integer((page - 1) * size)]);
    let mut stmt = conn.prepare(&format!(
        "SELECT {} FROM {page_source} ORDER BY {} LIMIT ? OFFSET ?",
        view.columns, view.order
    ))?;
    let items = stmt
        .query_map(params_from_iter(&args), view.row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({
        "kind":q.kind, "items":items, "total":total, "page":page, "page_size":size,
        "server_time":jiff::Timestamp::now().as_second(),
    }))
}
