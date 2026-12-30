//! Shared task lifecycle for server-side file creation. Keep staging, cancellation,
//! disk budgets and publication independent of the producer.
use super::{OUTPUT_LOCK, compress, remote, resumable::OutputStage};
use crate::{db::Database, ops, state::AppState, tasks};
use anyhow::{Context, Result};
use rusqlite::params;
use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
    time::Instant,
};
use tokio::sync::OwnedMutexGuard;
use url::Url;

pub(super) enum Source {
    Download { url: Url, persistent: bool },
    Archive(compress::Plan),
}

pub(crate) struct Job {
    source: Source,
    expected: String,
    dir: PathBuf,
    stage: OutputStage,
    _target_lock: OwnedMutexGuard<()>,
}

impl Job {
    pub(super) fn new(
        state: &AppState,
        dir: String,
        name: String,
        source: Source,
        expected: String,
    ) -> Result<Self> {
        Self::reserve(OutputStage::create(state, dir, name)?, source, expected)
    }

    pub(super) fn reserve(stage: OutputStage, source: Source, expected: String) -> Result<Self> {
        let target = stage.target();
        let lock = ops::try_lock_resource(&format!("{OUTPUT_LOCK}{target}"))
            .ok_or(crate::files::RevisionConflict)?;
        let dir = PathBuf::from(&target)
            .parent()
            .context("missing destination")?
            .to_owned();
        Ok(Job {
            source,
            expected,
            dir,
            stage,
            _target_lock: lock,
        })
    }
}

pub(super) const CHECK_INTERVAL: u64 = 16 * 1024 * 1024;

pub(super) enum Failure {
    Changed,
    Unsupported,
    Tool,
    Pack,
    Network,
    Stalled,
    Status(u16),
    Protocol,
    Certificate,
    Blocked,
    Space,
    Disk,
    Conflict,
    Checksum,
    Checkpoint,
    Cancelled,
}
impl Failure {
    pub(super) fn storage(err: anyhow::Error) -> Self {
        if err.is::<crate::files::RevisionConflict>() {
            return Self::Conflict;
        }
        match err
            .downcast_ref::<std::io::Error>()
            .map(std::io::Error::kind)
        {
            Some(ErrorKind::AlreadyExists) => Self::Conflict,
            Some(ErrorKind::StorageFull) => Self::Space,
            _ => Self::Disk,
        }
    }
    pub(super) fn label(&self) -> &'static str {
        match self {
            Self::Changed => "changed",
            Self::Unsupported => "unsupported",
            Self::Tool => "tool",
            Self::Pack => "packfailed",
            Self::Status(_) => "http",
            Self::Network => "network",
            Self::Stalled => "stalled",
            Self::Protocol => "protocol",
            Self::Certificate => "certificate",
            Self::Blocked => "blocked",
            Self::Space => "space",
            Self::Disk => "disk",
            Self::Conflict => "conflict",
            Self::Checksum => "checksum",
            Self::Checkpoint => "checkpoint",
            Self::Cancelled => "cancelled",
        }
    }
    pub(super) fn temporary(&self) -> bool {
        matches!(
            self,
            Self::Network | Self::Stalled | Self::Status(408 | 429 | 500 | 502 | 503 | 504)
        )
    }
}
impl From<std::io::Error> for Failure {
    fn from(err: std::io::Error) -> Self {
        if err.kind() == ErrorKind::StorageFull {
            Self::Space
        } else {
            Self::Disk
        }
    }
}

pub(super) async fn capacity(dir: &Path) -> Result<u64, Failure> {
    let dir = dir.to_owned();
    tokio::task::spawn_blocking(move || ops::archive_space(&dir, 0))
        .await
        .map_err(|_| Failure::Disk)?
        .map(|s| s.payload_limit())
        .map_err(|_| Failure::Disk)
}

pub(super) struct Progress {
    db: Database,
    id: i64,
    pub(super) written: u64,
    pub(super) total: Option<u64>,
    pub(super) attempt: u8,
    last: Instant,
    previous: u64,
    stage: String,
    recovered: bool,
}

impl Progress {
    fn output(&self, running: bool, speed: u64) -> String {
        let mut text = format!(
            "[fetch attempt] {}\n[fetch bytes] {} {} {}\n",
            self.attempt,
            self.written,
            self.total.map_or_else(|| "-".to_owned(), |n| n.to_string()),
            speed
        );
        if self.recovered {
            text.push_str("[fetch recovered]\n");
        }
        if running && let Some(total) = self.total.filter(|v| *v > 0) {
            // Leave the last percent for checksum verification and atomic publication.
            let value = (u128::from(self.written) * 100 / u128::from(total)).min(99);
            text.push_str(&format!("[progress] {value}\n"));
        }
        text
    }

    pub(super) async fn update(&mut self, stage: &str) {
        let elapsed = self.last.elapsed().as_secs_f64();
        let speed = if stage.is_empty() {
            if elapsed < 1.0 {
                return;
            }
            (self.written.saturating_sub(self.previous) as f64 / elapsed) as u64
        } else {
            stage.clone_into(&mut self.stage);
            0
        };
        self.previous = self.written;
        self.last = Instant::now();
        let output = self.output(true, speed) + &self.stage;
        let db = self.db.clone();
        let id = self.id;
        // The SQLite connection is shared. A busy database must not block a
        // Tokio worker or queue up an unbounded backlog of progress writes.
        let result = tokio::task::spawn_blocking(move || {
            db.with_conn(|c| {
                c.execute(
                    "UPDATE tasks SET output=?1 WHERE id=?2 AND status='running'",
                    params![output, id],
                )?;
                Ok(())
            })
        })
        .await;
        match result {
            Ok(Ok(())) => (),
            Ok(Err(err)) => tracing::warn!("cannot update file task #{id}: {err}"),
            Err(err) => tracing::warn!("file progress worker #{id}: {err}"),
        }
    }

    fn finish(&self, status: &str, message: &str) {
        let output = self.output(false, 0) + message;
        if let Err(err) = self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "UPDATE tasks SET output=?1, status=?2, finished_at=unixepoch()
                 WHERE id=?3 AND status='running'",
                params![output, status, self.id],
            )?;
            tx.execute("DELETE FROM task_checkpoints WHERE task_id=?1", [self.id])?;
            tx.commit()?;
            Ok(())
        }) {
            tracing::error!("cannot finish file task #{}: {err}", self.id);
        }
    }
}

impl Job {
    fn action(&self) -> &'static str {
        match self.source {
            Source::Download { .. } => "files.download",
            Source::Archive(_) => "files.compress",
        }
    }

    pub(crate) fn enqueue(
        self,
        state: AppState,
        user: crate::auth::Principal,
        ip: String,
    ) -> Result<i64> {
        let target = self.stage.target();
        let (id, journal) = state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO tasks(action, target, status, output, created_at)
                 VALUES(?1, ?2, 'running', ?3, unixepoch())",
                params![self.action(), target, "[fetch queued]\n"],
            )?;
            let id = tx.last_insert_rowid();
            let journal = if let Source::Download {
                url,
                persistent: true,
            } = &self.source
            {
                let journal =
                    remote::Journal::new(&state, id, &self.stage, url, &self.expected, &user)?;
                journal
                    .insert(&tx)
                    .context("could not protect download checkpoint")?;
                Some(journal)
            } else {
                None
            };
            tx.commit()?;
            Ok((id, journal))
        })?;
        self.start(state, id, user.username, ip, journal)?;
        Ok(id)
    }

    pub(super) fn start(
        mut self,
        state: AppState,
        id: i64,
        actor: String,
        ip: String,
        journal: Option<remote::Journal>,
    ) -> Result<()> {
        let target = self.stage.target();
        let action = self.action();
        let mut progress = Progress {
            db: state.db.clone(),
            id,
            written: 0,
            total: None,
            attempt: 0,
            last: Instant::now(),
            previous: 0,
            stage: String::new(),
            recovered: journal.as_ref().is_some_and(|j| j.recovered),
        };
        let control = tasks::Control::register(id)
            .inspect_err(|_| progress.finish("failed", "[fetch failed]\n"))?;
        self.stage.preserve = journal.is_some();
        tokio::spawn(async move {
            let result = self.run(state, control, &mut progress, journal).await;
            let (status, message) = match result {
                Ok((sha, revision)) => {
                    let checksum = if sha.is_empty() {
                        String::new()
                    } else {
                        format!("[fetch sha256] {sha}\n")
                    };
                    let binding = revision
                        .map(|value| format!("[fetch revision] {value}\n"))
                        .unwrap_or_default();
                    (
                        "success",
                        format!("[fetch saved]\n{checksum}{binding}[progress] 100\n"),
                    )
                }
                Err(Failure::Cancelled) => ("cancelled", "[fetch cancelled]\n".to_owned()),
                Err(Failure::Status(code)) => ("failed", format!("[fetch http] {code}\n")),
                Err(err) => ("failed", format!("[fetch {}]\n", err.label())),
            };
            if let Err(err) = tokio::task::spawn_blocking(move || {
                progress.finish(status, &message);
                progress.db.log_operation(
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
                tracing::error!("file completion worker #{id}: {err}");
            }
        });
        Ok(())
    }

    async fn run(
        self,
        state: AppState,
        mut control: tasks::Control,
        progress: &mut Progress,
        journal: Option<remote::Journal>,
    ) -> Result<(String, Option<String>), Failure> {
        let Self {
            source,
            expected,
            dir,
            mut stage,
            _target_lock,
        } = self;
        let transfer = async {
            let file = tokio::select! {
                biased;
                _ = control.requested() => return Err(Failure::Cancelled),
                file = stage.open_async() => file.map_err(Failure::storage)?,
            };
            let result = match source {
                Source::Download { url, .. } => tokio::select! {
                    biased;
                    _ = control.requested() => return Err(Failure::Cancelled),
                    result = remote::receive(&url, &dir, file, progress, &expected, journal) => result,
                },
                Source::Archive(plan) => plan.run(&dir, file, progress, &mut control).await,
            };
            // Cancellation must stop before the atomic commit starts.
            if control.close().is_some() {
                return Err(Failure::Cancelled);
            }
            Ok(result?)
        }.await;
        let meta = match transfer {
            Ok(value) => value,
            Err(error) => {
                // Cancellation and terminal failures are explicit outcomes. A
                // runtime dropped mid-transfer never reaches this cleanup.
                stage.preserve = false;
                return Err(error);
            }
        };
        progress.update("[fetch saving]\n").await;
        let written = progress.written;
        let revision = tokio::task::spawn_blocking(move || stage.publish(&state, &meta, written))
            .await
            .map_err(|_| Failure::Disk)?
            .map_err(Failure::storage)?;
        Ok((expected, revision))
    }
}
