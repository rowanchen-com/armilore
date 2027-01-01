//! Independent observation clocks. A slow application lock must not delay the
//! host sampler, and a cached result must never be counted as multiple checks.
use super::{Batch, Readings, Rule, Source, Tracker};
use crate::{catalog::probe, state::AppState};
use futures_util::{StreamExt, stream};
use jiff::Timestamp;
use rusqlite::Connection;
use std::{collections::BTreeSet, time::Duration};
use tokio::time::{MissedTickBehavior, interval};

pub(crate) fn start(state: &AppState) {
    for source in [
        Source::Applications,
        Source::Containers,
        Source::Services,
        Source::Databases,
        Source::Websites,
    ] {
        let state = state.clone();
        tokio::spawn(async move {
            let mut traffic = super::websites::Traffic::default();
            let mut timer = interval(Duration::from_secs(source.interval()));
            timer.set_missed_tick_behavior(MissedTickBehavior::Delay);
            loop {
                timer.tick().await;
                sample(&state, source, &mut traffic).await;
            }
        });
    }
}

async fn sample(state: &AppState, source: Source, traffic: &mut super::websites::Traffic) {
    let rules = match Tracker::rules(&state.db, source) {
        Ok(rules) => rules,
        Err(err) => {
            // Break confirmation streaks without discarding a partially read
            // access log. A database error does not mean the rules were removed.
            tracing::error!("load health rules: {err}");
            state
                .telemetry
                .alerts
                .series(source)
                .publish(super::Window::new(), 2 * source.interval() as i64);
            return;
        }
    };
    let mut readings = Readings::default();
    match source {
        Source::Applications => match probe::probe_all_installed(state).await {
            Ok(rows) => {
                for (name, healthy) in rows {
                    readings.status("app", name, healthy);
                }
            }
            Err(err) => tracing::warn!("application inventory: {err}"),
        },
        Source::Containers => {
            let names = crate::docker::container_health().await.ok().map(|entries| {
                let mut names = Vec::with_capacity(entries.len());
                for (name, healthy) in entries {
                    if let Some(healthy) = healthy {
                        readings.status("container", name.clone(), healthy);
                    }
                    names.push(name);
                }
                names.sort_unstable();
                names
            });
            if let Ok(mut inventory) = state.telemetry.containers.write() {
                *inventory = names;
            }
        }
        Source::Services => {
            services(&rules, &mut readings).await;
        }
        Source::Databases => {
            if !rules.is_empty() {
                match super::databases::check(state, &rules).await {
                    Ok(checks) => readings.databases = checks,
                    Err(error) => tracing::warn!("database inventory: {error}"),
                }
            }
        }
        Source::Websites => {
            if rules.is_empty() {
                traffic.clear();
            } else if let Err(err) =
                super::websites::collect(state, &rules, traffic, &mut readings).await
            {
                tracing::warn!("website statistics unavailable: {err}");
            }
        }
        Source::Host => return,
    }
    let snapshot = state.telemetry.snapshot();
    state.telemetry.alerts.process(
        &state.db,
        Batch {
            source,
            rules,
            host: &snapshot.host.hostname,
            time: Timestamp::now().as_second(),
            readings,
        },
        true,
    );
}

async fn services(rules: &[Rule], readings: &mut Readings) {
    if rules.iter().any(|rule| rule.metric == "project")
        && let Err(err) = managed_projects(rules, readings).await
    {
        tracing::warn!("managed process inventory: {err}");
    }
    let units = rules
        .iter()
        .filter(|r| r.metric == "service")
        .map(|r| r.target.clone())
        .collect::<BTreeSet<_>>();
    let mut checks = stream::iter(units)
        .map(|name| async move {
            let status = crate::host::systemd::unit_state(&name).await;
            (name, status)
        })
        .buffer_unordered(4);
    while let Some((name, result)) = checks.next().await {
        let Ok(status) = result else {
            continue;
        };
        let healthy = match status.as_deref() {
            Some("active" | "reloading") => true,
            Some("inactive" | "failed") => false,
            _ => continue,
        };
        readings.status("service", name, healthy);
    }
}

// Only collect HTTP readings for explicit project rules. A healthy process
// alone cannot tell us whether a project is still serving requests.
async fn managed_projects(rules: &[Rule], readings: &mut Readings) -> anyhow::Result<()> {
    use crate::host::{daemons, projects};
    let selected = {
        let Some(_guard) = crate::ops::try_lock_resource("system") else {
            return Ok(());
        };
        daemons::inventory()?
            .into_iter()
            .filter(|(name, _)| {
                rules
                    .iter()
                    .any(|r| r.metric == "project" && (r.target.is_empty() || &r.target == name))
            })
            .filter_map(|(name, unit)| {
                let raw = daemons::definition_text(&name).ok()?;
                Some((name, unit, raw))
            })
            .collect::<Vec<_>>()
    };
    let batches = selected
        .iter()
        .map(|(_, unit, _)| unit.clone())
        .collect::<Vec<_>>();
    let mut statuses = daemons::status::inspect(&batches).await;
    let checks = selected.into_iter().filter_map(|(name, unit, raw)| {
        let status = statuses.remove(&unit)?;
        let running = status.running()?;
        let project = projects::Project::read(&raw).ok()?;
        Some(async move {
            let healthy = match project {
                Some(project) if running => {
                    projects::check_endpoint(&project, status).await.is_ok()
                }
                _ => running,
            };
            (name, raw, healthy)
        })
    });
    let mut checks = stream::iter(checks).buffer_unordered(4);
    let mut observed = Vec::new();
    while let Some(result) = checks.next().await {
        observed.push(result);
    }
    // A deployment can finish while a project is responding. Drop a stale
    // reading instead of attributing it to the new service at the same name.
    if let Some(_guard) = crate::ops::try_lock_resource("system") {
        readings.projects = Some(daemons::inventory()?.into_keys().collect());
        for (name, raw, healthy) in observed {
            if daemons::definition_text(&name).is_ok_and(|current| current == raw) {
                readings.status("project", name, healthy);
            }
        }
    }
    Ok(())
}

pub(crate) fn certificates(c: &Connection) -> rusqlite::Result<Vec<(String, i64)>> {
    // Include the immutable id: names need not be unique. Renewal keeps the id
    // and name even when it replaces the fingerprint and validity period.
    let mut stmt = c.prepare("SELECT id,name,not_after FROM certificates ORDER BY name,id")?;
    let rows = stmt.query_map([], |r| {
        let id = r.get::<_, i64>(0)?;
        let raw = r.get::<_, String>(1)?;
        let name: String = raw.chars().filter(|c| !c.is_control()).take(120).collect();
        Ok((format!("#{id} · {name}"), r.get(2)?))
    })?;
    rows.collect()
}

/// Only the authoritative inventory may retire a removed resource. A failed
/// health probe, an application task, or a missing mount never proves removal.
pub(super) fn reconcile(
    c: &Connection,
    source: Source,
    rules: &[Rule],
    readings: &mut Readings,
    time: i64,
) -> rusqlite::Result<()> {
    if let Some(known) = readings.projects.take() {
        close_removed(c, "project", &known)?;
    }
    match source {
        Source::Websites => super::websites::reconcile(c, readings),
        Source::Databases => {
            let known = super::databases::reconcile(c, readings)?;
            close_removed(c, "database", &known)
        }
        Source::Applications => {
            let mut stmt = c.prepare("SELECT name FROM app_installs")?;
            let names = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<BTreeSet<_>>>()?;
            readings.retain("app", &names);
            close_removed(c, "app", &names)
        }
        Source::Services => {
            for metric in ["cert_expire", "website_expire"] {
                if !rules.iter().any(|r| r.metric == metric) {
                    continue;
                }
                let rows = if metric == "cert_expire" {
                    certificates(c)?
                } else {
                    super::websites::inventory(c)?
                        .into_iter()
                        .filter(|s| s.expires > 0)
                        .map(|s| (s.target, s.expires))
                        .collect()
                };
                let mut known = BTreeSet::new();
                for (target, expires) in rows {
                    known.insert(target.clone());
                    if expires <= 0 {
                        continue;
                    }
                    // A threshold of zero must only match expired targets.
                    let remaining = expires.saturating_sub(time) as f64 / 86400.0;
                    let days = if remaining > 0.0 {
                        remaining.ceil()
                    } else {
                        remaining.floor()
                    };
                    readings.insert(metric, target, days);
                }
                close_removed(c, metric, &known)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

pub(super) fn close_removed(
    c: &Connection,
    metric: &str,
    known: &BTreeSet<String>,
) -> rusqlite::Result<()> {
    let mut stmt = c.prepare_cached(
        "SELECT id,target FROM alert_events
        WHERE metric=?1 AND resolved_at IS NULL",
    )?;
    let rows = stmt.query_map([metric], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut removed = Vec::new();
    for row in rows {
        let (id, target) = row?;
        if !known.contains(&target) {
            removed.push(id);
        }
    }
    for id in removed {
        super::close_absent(c, id, "removed")?;
    }
    Ok(())
}
