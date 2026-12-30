//! Only probe configured profiles selected by enabled rules. No raw client
//! output, credentials or connection details enter telemetry or notifications.
use super::{Readings, Rule};
use crate::{
    databases::{ProfileCreds, load_profile},
    state::AppState,
};
use futures_util::{StreamExt, stream};
use rusqlite::{Connection, params};
use std::{collections::BTreeSet, time::Duration};

pub(crate) fn names(c: &Connection) -> rusqlite::Result<BTreeSet<String>> {
    let mut stmt = c.prepare_cached("SELECT name FROM database_profiles ORDER BY name")?;
    let rows = stmt.query_map([], |r| r.get(0))?;
    rows.collect()
}

pub(super) struct Check {
    name: String,
    profile: ProfileCreds,
    up: bool,
}

async fn probe(state: &AppState, name: String) -> Option<Check> {
    let profile = load_profile(state, &name).ok()?;
    let up = match tokio::time::timeout(Duration::from_secs(5), profile.probe()).await {
        Ok(Ok(())) => true,
        // Missing local executables are a sampling gap, not a server failure.
        Ok(Err(e))
            if e.downcast_ref::<std::io::Error>().is_some_and(|io| {
                matches!(
                    io.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
                )
            }) =>
        {
            return None;
        }
        _ => false,
    };
    Some(Check { name, profile, up })
}

pub(super) async fn check(state: &AppState, rules: &[Rule]) -> anyhow::Result<Vec<Check>> {
    let mut selected = state.db.with_conn(|c| Ok(names(c)?))?;
    selected.retain(|name| {
        rules
            .iter()
            .any(|r| r.target.is_empty() || &r.target == name)
    });
    let mut pending = stream::iter(selected)
        .map(|name| probe(state, name))
        .buffer_unordered(4);
    let mut checked = Vec::new();
    while let Some(row) = pending.next().await {
        if let Some(check) = row {
            checked.push(check);
        }
    }
    Ok(checked)
}

// An administrator may have changed a password or replaced a connection while
// the old probe was pending. Compare the snapshot within the evaluation transaction.
pub(super) fn reconcile(
    c: &Connection,
    readings: &mut Readings,
) -> rusqlite::Result<BTreeSet<String>> {
    let known = names(c)?;
    let mut current=c.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM database_profiles WHERE name=?1 AND engine=?2 AND host=?3 AND port=?4
         AND username=?5 AND password=?6 AND created_at=?7)"
    )?;
    for Check { name, profile, up } in std::mem::take(&mut readings.databases) {
        let conn = &profile.connection;
        if current.query_row(
            params![
                name,
                conn.engine,
                conn.host,
                conn.port,
                conn.username,
                profile.password,
                profile.created_at
            ],
            |r| r.get::<_, bool>(0),
        )? {
            readings.status("database", name, up);
        }
    }
    Ok(known)
}
