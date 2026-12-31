//! A selection stores IDs. Resolve groups and remove overlaps only when a run is reserved.
use crate::backups::website::Link;
use anyhow::{Result, ensure};
use rusqlite::{Connection, params};
use serde::Serialize;
use std::collections::HashMap;

#[derive(Default, Serialize)]
pub(crate) struct Selection {
    website_ids: Vec<i64>,
    website_group_ids: Vec<i64>,
    labels: Vec<String>,
    missing: usize,
}

pub(crate) fn selections(c: &Connection) -> Result<HashMap<i64, Selection>> {
    let mut list = HashMap::<i64, Selection>::new();
    let mut query = c.prepare(
        "SELECT t.schedule_id,t.group_id,t.website_id,coalesce(g.name,w.primary_domain,t.label),
                g.id IS NULL AND w.id IS NULL
         FROM schedule_site_targets t
         LEFT JOIN website_groups g ON g.id=t.group_id
         LEFT JOIN websites w ON w.id=t.website_id AND w.site_type IN ('static','php')
         ORDER BY t.schedule_id,t.group_id IS NULL,4",
    )?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let item = list.entry(row.get(0)?).or_default();
        if let Some(group) = row.get::<_, Option<i64>>(1)? {
            item.website_group_ids.push(group);
        } else {
            item.website_ids.push(row.get(2)?);
        }
        item.labels.push(row.get(3)?);
        if row.get::<_, bool>(4)? {
            item.missing += 1;
        }
    }
    Ok(list)
}

/// Called in the schedule transaction. A bad reference rolls back the whole edit.
pub(crate) fn save(
    c: &Connection,
    id: i64,
    mode: &str,
    sites: &[i64],
    groups: &[i64],
) -> Result<()> {
    c.execute(
        "DELETE FROM schedule_site_targets WHERE schedule_id=?1",
        [id],
    )?;
    if mode == "all" || mode.is_empty() {
        ensure!(
            sites.is_empty() && groups.is_empty(),
            "unexpected website selection"
        );
        return Ok(());
    }
    ensure!(
        mode == "selection" && !(sites.is_empty() && groups.is_empty()),
        "select websites or groups"
    );
    let mut add_group = c.prepare(
        "INSERT INTO schedule_site_targets(schedule_id,group_id,label)
         SELECT ?1,id,name FROM website_groups WHERE id=?2",
    )?;
    let mut add_site = c.prepare(
        "INSERT INTO schedule_site_targets(schedule_id,website_id,label)
         SELECT ?1,id,primary_domain FROM websites WHERE id=?2 AND site_type IN ('static','php')",
    )?;
    for group in groups.iter().collect::<std::collections::BTreeSet<_>>() {
        ensure!(
            *group > 0 && add_group.execute(params![id, group])? == 1,
            "website group #{group} no longer exists"
        );
    }
    for site in sites.iter().collect::<std::collections::BTreeSet<_>>() {
        ensure!(
            *site > 0 && add_site.execute(params![id, site])? == 1,
            "website #{site} no longer has a managed directory"
        );
    }
    Ok(())
}

pub(super) fn snapshot(c: &Connection, schedule: i64, task: i64, mode: &str) -> Result<()> {
    ensure!(
        matches!(mode, "all" | "selection"),
        "unknown website backup selection"
    );
    c.execute(
        "INSERT INTO schedule_backup_results(task_id,website_id,revision,target)
         SELECT ?1,w.id,w.revision,w.primary_domain FROM websites w
         WHERE w.site_type IN ('static','php') AND (?2 OR
           w.id IN (SELECT website_id FROM schedule_site_targets WHERE schedule_id=?3)
           OR w.group_id IN (SELECT group_id FROM schedule_site_targets WHERE schedule_id=?3))
         UNION ALL
         SELECT ?1,t.website_id,-1,t.label FROM schedule_site_targets t
         WHERE NOT ?2 AND t.schedule_id=?3 AND t.website_id IS NOT NULL AND NOT EXISTS(
           SELECT 1 FROM websites w WHERE w.id=t.website_id AND w.site_type IN ('static','php'))",
        params![task, mode == "all", schedule],
    )?;
    let include: bool = c.query_row(
        "SELECT include_site_databases FROM schedules WHERE id=?1",
        [schedule],
        |r| r.get(0),
    )?;
    if include {
        capture_databases(c, task)?;
    }
    Ok(())
}

/// Resolve once inside the task reservation transaction. A retry copies this
/// exact selection, even when membership changes before the next scheduled run.
pub(super) fn capture_databases(c: &Connection, task: i64) -> Result<()> {
    let mut selection=c.prepare("SELECT id,website_id,target FROM schedule_backup_results WHERE task_id=?1 AND revision>=0 ORDER BY id")?;
    let sites = selection
        .query_map([task], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut pin =
        c.prepare("UPDATE schedule_backup_results SET website_database=?2 WHERE id=?1")?;
    let mut failed =
        c.prepare("UPDATE schedule_backup_results SET status='failed',detail=?2 WHERE id=?1")?;
    for (id, site, domain) in sites {
        match Link::current(c, site) {
            Ok(Some(link)) => {
                pin.execute(params![id, serde_json::to_string(&link)?])?;
            }
            Ok(None) => {}
            Err(err) => {
                let detail = format!("Cannot include linked database: {err:#}");
                failed.execute(params![id, detail])?;
                c.execute(
                    "UPDATE tasks SET output=output||?2 WHERE id=?1",
                    params![task, format!("[failed] {domain} · {detail}\n")],
                )?;
            }
        }
    }
    Ok(())
}
