//! Reserve package work and instance names before a worker starts.
use crate::catalog::{AppPackage, version_subdirectory};
use crate::db::Database;
use anyhow::{Result, ensure};
use jiff::Timestamp;
use rusqlite::{Transaction, params};

pub(in crate::catalog) fn insert(
    tx: &Transaction<'_>,
    package: &str,
    action: &str,
    target: &str,
) -> Result<Option<i64>> {
    // Lifecycle jobs for distinct local containers can queue together. Docker
    // still executes them under its daemon lock and checks protected targets.
    let independent = package == "docker"
        && matches!(
            action,
            "start" | "stop" | "restart" | "pause" | "unpause" | "kill" | "container.remove"
        );
    let running: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM tasks WHERE package=?1 AND status='running'
            AND (NOT ?2 OR target=?3 OR action NOT IN
            ('start','stop','restart','pause','unpause','kill','container.remove')))",
        params![package, independent, target],
        |r| r.get(0),
    )?;
    if running {
        return Ok(None);
    }
    let initial_output = format!("[armilore] queued action '{action}' for '{package}'\n");
    tx.execute(
        "INSERT INTO tasks (package, action, target, status, output, created_at)
         VALUES (?1, ?2, ?3, 'running', ?4, ?5)",
        params![
            package,
            action,
            target,
            initial_output,
            Timestamp::now().as_second()
        ],
    )?;
    Ok(Some(tx.last_insert_rowid()))
}

/// Names are shared across all packages. Native instances also share a directory
/// unless the install action assigns each version its own subdirectory.
pub(crate) fn install(
    db: &Database,
    package: &AppPackage,
    target: &str,
    version: &str,
) -> Result<Option<i64>> {
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let taken: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM app_installs WHERE name=?1)
                 OR EXISTS(SELECT 1 FROM tasks WHERE target=?1 AND action='install' AND status='running')",
            [target], |row| row.get(0),
        )?;
        ensure!(!taken, "instance '{target}' already exists or is being installed");
        if !package.is_container() {
            let segment = version_subdirectory(&package.actions, version);
            let occupied: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_installs
                 WHERE package=?1 AND deployment='standalone'
                   AND (?2 IS NULL OR version=?2))",
                params![package.id, segment], |row| row.get(0),
            )?;
            ensure!(!occupied, "the native installation directory is already in use");
            for conflict in &package.conflicts {
                let blocked: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM app_installs WHERE package=?1 AND deployment='standalone')
                     OR EXISTS(SELECT 1 FROM tasks WHERE package=?1 AND action='install' AND status='running')",
                    [conflict], |row| row.get(0),
                )?;
                ensure!(!blocked, "{} conflicts with {conflict}", package.name);
            }
        }
        let id = insert(&tx, &package.id, "install", target)?;
        tx.commit()?;
        Ok(id)
    })
}

pub(crate) fn action(
    db: &Database,
    package: &str,
    action: &str,
    target: &str,
) -> Result<Option<i64>> {
    reserve(db, package, action, target, Operation::default())
}

/// The task and the non-replayable upload receipt must commit together.
pub(crate) fn from_upload(
    db: &Database,
    package: &str,
    action: &str,
    target: &str,
    receipt: &crate::tasks::UploadReceipt,
) -> Result<Option<i64>> {
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let Some(id) = insert(&tx, package, action, target)? else {
            return Ok(None);
        };
        receipt.save(&tx, id)?;
        tx.commit()?;
        Ok(Some(id))
    })
}

#[derive(Default)]
pub(crate) struct Operation<'a> {
    pub owner: Option<(i64, i64)>,
    pub replay: Option<&'a crate::tasks::Replay>,
    pub retry_parent: Option<i64>,
    pub upgrade: Option<&'a crate::catalog::InstalledAppConfig>,
    pub recommended: Option<&'a str>,
}

pub(crate) fn reserve(
    db: &Database,
    package: &str,
    action: &str,
    target: &str,
    operation: Operation<'_>,
) -> Result<Option<i64>> {
    let Operation {
        owner,
        replay,
        retry_parent,
        upgrade,
        recommended,
    } = operation;
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        // Check the reviewed instance in the same transaction that reserves it.
        if let Some(cfg) = upgrade {
            let (params, custom, ignored): (String, bool, String) = tx.query_row(
                "SELECT params_json, CASE WHEN json_valid(advanced_json) THEN COALESCE(json_extract(advanced_json,'$.edit_compose'),0) ELSE 0 END,
                        ignored_update
                 FROM app_installs WHERE id=?1 AND package=?2 AND name=?3 AND version=?4",
                params![cfg.install_id, package, target, cfg.version], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            let saved: std::collections::BTreeMap<String, String> = serde_json::from_str(&params)?;
            ensure!(saved == cfg.params && custom == cfg.advanced.edit_compose
                && recommended != Some(ignored.as_str()), "update selection changed");
        }
        if let Some((member, instance)) = owner {
            let granted: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_grants g
                 JOIN users u ON u.id=g.member_id JOIN app_installs i ON i.id=g.install_id
                 WHERE g.member_id=?1 AND g.install_id=?2 AND u.enabled=1 AND u.role='operator'
                   AND i.package=?3 AND i.name=?4)",
                params![member, instance, package, target],
                |r| r.get(0),
            )?;
            ensure!(
                granted && matches!(action, "start" | "stop" | "restart" | "reload"),
                "instance permission revoked"
            );
        }
        let Some(id) = insert(&tx, package, action, target)? else {
            return Ok(None);
        };
        ensure!(
            retry_parent.is_none() || replay.is_some(),
            "retry no longer permitted"
        );
        if let Some(plan) = replay {
            crate::tasks::store_replay(&tx, id, retry_parent, plan)?;
        }
        if let Some((member, instance)) = owner {
            tx.execute(
                "INSERT INTO task_owners(task_id,member_id,install_id) VALUES(?1,?2,?3)",
                params![id, member, instance],
            )?;
        }
        tx.commit()?;
        Ok(Some(id))
    })
}

/// Check the target again after acquiring deployment locks. Grants may have
/// changed while the task waited for another operation.
pub(super) fn verify_target(
    db: &Database,
    task: i64,
    package: &str,
    name: &str,
    instance: Option<i64>,
    operator: Option<i64>,
) -> Result<()> {
    db.with_conn(|c| {
        if let Some(id) = instance {
            let exists: bool = c.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_installs
                 WHERE id=?1 AND package=?2 AND name=?3)",
                params![id, package, name],
                |row| row.get(0),
            )?;
            ensure!(exists, "application instance changed before execution");
        }
        if let Some(member) = operator {
            let authorized: bool = c.query_row(
                "SELECT EXISTS(SELECT 1 FROM task_owners o
                 JOIN app_grants g ON g.member_id=o.member_id AND g.install_id=o.install_id
                 JOIN users u ON u.id=o.member_id
                 WHERE o.task_id=?1 AND o.member_id=?2 AND o.install_id=?3
                   AND u.enabled=1 AND u.role='operator')",
                params![task, member, instance],
                |row| row.get(0),
            )?;
            ensure!(authorized, "operator grant revoked before task dispatch");
        }
        Ok(())
    })
}
