//! Background file transfers use the same cancellation registry, audit trail
//! and task list as extraction. Completion is tracked per selected root.
use super::{Item, Published};
use crate::{
    db::Database,
    files::{self, clean_path_str, transfer::OUTPUT_LOCK},
    ops,
    state::AppState,
    tasks::{self, Cancelled, Control},
};
use anyhow::{Result, ensure};
use rusqlite::params;
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

struct Live {
    db: Database,
    id: i64,
    control: Control,
    total: usize,
    index: usize,
    history: String,
    current: [String; 2],
    last: Option<Instant>,
}

#[derive(Default)]
pub(super) struct Monitor<'a>(Option<&'a mut Live>);

impl Monitor<'_> {
    pub(super) fn check(&self) -> Result<()> {
        ensure!(
            !self.0.as_ref().is_some_and(|live| tasks::flags(live.id).1),
            Cancelled
        );
        Ok(())
    }

    fn report(
        &mut self,
        path: &Path,
        fraction: f64,
        detail: impl FnOnce() -> String,
    ) -> Result<()> {
        self.check()?;
        self.snapshot(path, fraction, detail)
    }

    fn snapshot(
        &mut self,
        path: &Path,
        fraction: f64,
        detail: impl FnOnce() -> String,
    ) -> Result<()> {
        let Some(live) = &mut self.0 else {
            return Ok(());
        };
        if live
            .last
            .is_some_and(|at| at.elapsed() < Duration::from_millis(700))
        {
            return Ok(());
        }
        live.last = Some(Instant::now());
        let percent = ((live.index as f64 + fraction) * 100.0 / live.total as f64).min(99.0) as u8;
        let output = format!(
            "{}[transfer current] {}\n[transfer {}]\n[progress] {percent}\n",
            live.history,
            json!([live.current[0], live.current[1], path.to_string_lossy()]),
            detail()
        );
        live.db.with_conn(|db| {
            let rows = db.execute(
                "UPDATE tasks SET output=?1 WHERE id=?2 AND status='running'",
                params![output, live.id],
            )?;
            ensure!(rows == 1, "file task is no longer active");
            Ok(())
        })
    }

    pub(super) fn scanning(&mut self, path: &Path, n: u64) -> Result<()> {
        self.report(path, 0., || format!("scan {n}"))
    }
    pub(super) fn copying(
        &mut self,
        path: &Path,
        n: u64,
        total: u64,
        bytes: u64,
        size: u64,
    ) -> Result<()> {
        let ratio = if size == 0 {
            n as f64 / total as f64
        } else {
            bytes as f64 / size as f64
        };
        self.report(path, 0.95 * ratio, || {
            format!("copy {n} {total} {bytes} {size}")
        })
    }
    pub(super) fn verifying(&mut self, path: &Path) -> Result<()> {
        self.report(path, 0.96, || "verify".into())
    }
    pub(super) fn preserving(&mut self, bytes: u64, size: u64) -> Result<()> {
        self.report(Path::new(""), 0.97, || format!("backup {bytes} {size}"))
    }
    pub(super) fn preserved(&mut self, id: String, time: i64, size: u64) {
        if let Some(live) = &mut self.0 {
            live.history.push_str(&format!(
                "[transfer preserved] {}\n",
                json!([live.current[1], id, time, size])
            ));
        }
    }
    pub(super) fn cleaning(&mut self, path: &Path, n: u64, total: u64) {
        // Cancellation only applies to the next item once the target is live.
        // A failed progress update must not interrupt source cleanup either.
        if let Err(err) = self.snapshot(path, 0.98, || format!("cleanup {n} {total}")) {
            tracing::warn!("file move progress update failed: {err}");
        }
    }
    pub(super) fn before_commit(&mut self) -> Result<()> {
        self.check()?;
        if let Some(live) = &mut self.0
            && live.index + 1 == live.total
        {
            ensure!(live.control.close().is_none(), Cancelled);
        }
        Ok(())
    }
}

fn reason(err: &anyhow::Error) -> &'static str {
    use std::io::ErrorKind;
    if err.is::<files::RevisionConflict>() {
        return "changed";
    }
    match err
        .downcast_ref::<std::io::Error>()
        .map(std::io::Error::kind)
    {
        Some(ErrorKind::AlreadyExists) => "exists",
        Some(ErrorKind::NotFound) => "changed",
        Some(ErrorKind::StorageFull) => "space",
        Some(ErrorKind::PermissionDenied) => "denied",
        Some(ErrorKind::Unsupported) => "unsupported",
        _ => "other",
    }
}

fn skipped(output: &mut String, items: &[Item]) {
    for item in items {
        output.push_str(&format!(
            "[transfer skipped] {}\n",
            json!([
                clean_path_str(&item.source),
                clean_path_str(&item.target),
                item.revision
            ])
        ));
    }
}

fn run(state: &AppState, items: Vec<Item>, moving: bool, mut live: Live) -> (&'static str, String) {
    let mut success = 0;
    let mut failed = 0;
    let mut published = 0;
    let total = items.len();
    for (index, item) in items.iter().enumerate() {
        live.index = index;
        live.current = [clean_path_str(&item.source), clean_path_str(&item.target)];
        let mut monitor = Monitor(Some(&mut live));
        if monitor.check().is_err() {
            break;
        }
        // Once published, finish cleanup before acting on a pending stop.
        let result = item.execute(moving, Some(state), None, &mut monitor);
        let [source, target] = &live.current;
        match result {
            Ok(()) => {
                if moving && item.target.is_dir() {
                    files::favorites::relocated(state, &item.source, &item.target);
                }
                success += 1;
                live.history
                    .push_str(&format!("[transfer saved] {}\n", json!([source, target])));
            }
            Err(err) if err.is::<Cancelled>() => break,
            Err(err) if err.is::<Published>() => {
                published += 1;
                live.history.push_str(&format!(
                    "[transfer published] {}\n",
                    json!([source, target, format!("{err:#}")])
                ));
            }
            Err(err) => {
                failed += 1;
                live.history.push_str(&format!(
                    "[transfer failed] {}\n",
                    json!([
                        source,
                        target,
                        format!("{err:#}"),
                        reason(&err),
                        item.revision
                    ])
                ));
            }
        }
    }
    live.control.close();
    let completed = success + failed + published;
    skipped(&mut live.history, &items[completed..]);
    let skipped = total - completed;
    live.history.push_str(&format!(
        "[transfer done {success} {failed} {skipped} {published}]\n"
    ));
    let status = if skipped > 0 {
        "cancelled"
    } else if published > 0 || (failed > 0 && success > 0) {
        "partial"
    } else if failed > 0 {
        "failed"
    } else {
        live.history.push_str("[progress] 100\n");
        "success"
    };
    (status, live.history)
}

pub(in crate::files) fn enqueue(
    state: AppState,
    actor: String,
    ip: String,
    moving: bool,
    directory: PathBuf,
    items: Vec<Item>,
) -> Result<i64> {
    let action = if moving { "files.move" } else { "files.copy" };
    let target = clean_path_str(&directory);
    let mut guards = Vec::with_capacity(items.len() * 2);
    for item in &items {
        for path in [&item.source, &item.target] {
            guards.push(
                ops::try_lock_resource(&format!("{OUTPUT_LOCK}{}", clean_path_str(path)))
                    .ok_or(files::RevisionConflict)?,
            );
        }
    }
    let total = items.len();
    let history = format!("[transfer queued {total}]\n");
    let (id, control) = state.db.with_conn(|db| {
        let tx = db.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO tasks(action,target,status,output,created_at)
            VALUES(?1,?2,'running',?3,unixepoch())",
            params![action, target, history],
        )?;
        let id = tx.last_insert_rowid();
        let ctrl = Control::register(id)?;
        tx.commit()?;
        Ok((id, ctrl))
    })?;
    tokio::spawn(async move {
        let db = state.db.clone();
        let result = tokio::task::spawn_blocking(move || {
            let _guards = guards;
            run(
                &state,
                items,
                moving,
                Live {
                    db: state.db.clone(),
                    id,
                    control,
                    total,
                    index: 0,
                    history,
                    current: Default::default(),
                    last: None,
                },
            )
        })
        .await;
        let (status, output) = result.unwrap_or_else(|error| {
            tracing::error!("file transfer worker #{id}: {error}");
            ("failed", "[transfer stopped]\n".to_string())
        });
        if let Err(err) = tokio::task::spawn_blocking(move || {
            if let Err(err) = db.with_conn(|c| {
                c.execute(
                    "UPDATE tasks SET status=?1,output=?2,finished_at=unixepoch()
                    WHERE id=?3 AND status='running'",
                    params![status, output, id],
                )?;
                Ok(())
            }) {
                tracing::error!("finish file transfer #{id}: {err}");
            }
            db.log_operation(
                "files",
                action,
                &format!("{target} / #{id}"),
                &actor,
                &ip,
                status,
            );
        })
        .await
        {
            tracing::error!("file transfer completion worker #{id}: {err}");
        }
    });
    Ok(id)
}
