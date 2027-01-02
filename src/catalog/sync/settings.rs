//! Transactional store preferences, scheduling, and sync status. Git and
//! filesystem lookups are deliberately outside SQLite transactions.

use super::{AUTO_SYNC_MAX_FAILURES, SyncJob, SyncKind, compute_next_auto_sync};
use crate::{
    catalog::{CatalogService, StoreSettings, runner},
    db::Database,
};
use anyhow::Result;
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, params};

/// A successful local scan does not resume a paused remote schedule.
#[derive(serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum AutoSync {
    Disabled,
    Scheduled,
    Retrying,
    Paused,
}

impl StoreSettings {
    fn auto_sync_state(&self) -> AutoSync {
        match self.consecutive_failures {
            _ if self.auto_sync_interval_hours == 0 => AutoSync::Disabled,
            0 => AutoSync::Scheduled,
            failures if failures >= AUTO_SYNC_MAX_FAILURES => AutoSync::Paused,
            _ => AutoSync::Retrying,
        }
    }

    /// Derived state belongs in API responses only, never in stored preferences.
    pub(crate) fn view(self) -> impl serde::Serialize {
        #[derive(serde::Serialize)]
        struct View {
            #[serde(flatten)]
            settings: StoreSettings,
            auto_sync_state: AutoSync,
            has_local_catalog: bool,
        }
        View {
            auto_sync_state: self.auto_sync_state(),
            has_local_catalog: super::has_local_catalog(self.catalog_path.as_ref()),
            settings: self,
        }
    }
}

/// Raw diagnostics may contain repository names or filesystem paths. Only
/// admins on the settings page receive them, never the overview or MCP.
#[derive(serde::Serialize)]
pub(crate) struct StoreSyncStatus {
    pub status: String,
    auto_sync_state: AutoSync,
    pub last_sync_at: i64,
    pub last_sync_success_at: i64,
    pub last_sync_commit: String,
    pub last_sync_mode: String,
    pub last_sync_trigger: String,
    pub consecutive_failures: u32,
    pub next_auto_sync_at: i64,
}

fn read(c: &Connection) -> Result<StoreSettings> {
    let raw: Option<String> = c
        .query_row(
            "SELECT value FROM settings WHERE key='app_store_settings'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let mut settings: StoreSettings = raw
        .as_deref()
        .map(serde_json::from_str)
        .transpose()?
        .unwrap_or_default();
    if settings.sync_branch.trim().is_empty() {
        settings.sync_branch = super::DEFAULT_BRANCH.to_owned();
    }
    if settings.last_sync_status.trim().is_empty() {
        settings.last_sync_status = "idle".to_owned();
    }
    Ok(settings)
}

fn write(c: &Connection, settings: &StoreSettings) -> Result<()> {
    c.execute(
        "INSERT INTO settings(key,value,updated_at) VALUES('app_store_settings',?1,unixepoch())
         ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
        [serde_json::to_string(settings)?],
    )?;
    Ok(())
}

/// The admin form sends only fields that changed. The task runner owns all
/// sync history and scheduling fields.
#[derive(serde::Deserialize)]
pub(crate) struct StoreChanges {
    install_allow_port: Option<bool>,
    upgrade_backup: Option<bool>,
    upgrade_delete_image: Option<bool>,
    uninstall_delete_backup: Option<bool>,
    uninstall_delete_image: Option<bool>,
    pub sync_repo_url: Option<String>,
    pub sync_branch: Option<String>,
    pub auto_sync_interval_hours: Option<u32>,
}

impl CatalogService {
    pub(crate) fn dashboard_sync_status(&self) -> Result<StoreSyncStatus> {
        let settings = self.db.with_conn(read)?;
        Ok(StoreSyncStatus {
            auto_sync_state: settings.auto_sync_state(),
            status: settings.last_sync_status,
            last_sync_at: settings.last_sync_at,
            last_sync_success_at: settings.last_sync_success_at,
            last_sync_commit: settings.last_sync_commit,
            last_sync_mode: settings.last_sync_mode,
            last_sync_trigger: settings.last_sync_trigger,
            consecutive_failures: settings.consecutive_failures,
            next_auto_sync_at: settings.next_auto_sync_at,
        })
    }

    pub(crate) fn load_store_settings(&self) -> Result<StoreSettings> {
        let mut settings = self.db.with_conn(read)?;
        let dir = self.catalog_dir();
        settings.catalog_path = dir.display().to_string();
        if settings.sync_repo_url.trim().is_empty() {
            settings.sync_repo_url = super::detect_git_remote(dir)
                .unwrap_or_else(|| super::DEFAULT_REPO_URL.to_string());
        }
        if settings.last_sync_commit.trim().is_empty()
            && let Some(commit) = super::detect_git_commit(dir)
        {
            settings.last_sync_commit = commit;
        }
        Ok(settings)
    }

    /// Copy only editable fields. A form opened before a sync must never
    /// overwrite its progress, result or failure count.
    pub(crate) fn configure_store(&self, input: StoreChanges) -> Result<Option<StoreSettings>> {
        let saved = self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            let mut settings = read(&tx)?;
            let source_changed = input
                .sync_repo_url
                .as_ref()
                .is_some_and(|v| v != &settings.sync_repo_url)
                || input
                    .sync_branch
                    .as_ref()
                    .is_some_and(|v| v != &settings.sync_branch);
            if source_changed && sync_running(&tx)? {
                return Ok(false);
            }
            let changed = source_changed
                || input
                    .auto_sync_interval_hours
                    .is_some_and(|v| v != settings.auto_sync_interval_hours);
            if let Some(value) = input.install_allow_port {
                settings.install_allow_port = value;
            }
            if let Some(value) = input.upgrade_backup {
                settings.upgrade_backup = value;
            }
            if let Some(value) = input.upgrade_delete_image {
                settings.upgrade_delete_image = value;
            }
            if let Some(value) = input.uninstall_delete_backup {
                settings.uninstall_delete_backup = value;
            }
            if let Some(value) = input.uninstall_delete_image {
                settings.uninstall_delete_image = value;
            }
            if let Some(value) = input.sync_repo_url {
                settings.sync_repo_url = value;
            }
            if let Some(value) = input.sync_branch {
                settings.sync_branch = value;
            }
            if let Some(value) = input.auto_sync_interval_hours {
                settings.auto_sync_interval_hours = value;
            }
            if changed {
                settings.consecutive_failures = 0;
                if source_changed || settings.last_sync_status == "degraded" {
                    settings.last_sync_status = "idle".into();
                    settings.last_sync_message.clear();
                }
            }
            if changed || settings.next_auto_sync_at <= 0 {
                settings.next_auto_sync_at = compute_next_auto_sync(
                    Timestamp::now().as_second(),
                    settings.auto_sync_interval_hours,
                    settings.consecutive_failures,
                );
            }
            write(&tx, &settings)?;
            tx.commit()?;
            Ok(true)
        })?;
        saved.then(|| self.load_store_settings()).transpose()
    }
}

fn sync_running(c: &Connection) -> Result<bool> {
    Ok(c.query_row(
        "SELECT EXISTS(SELECT 1 FROM tasks WHERE package='appstore' AND status='running')",
        [],
        |row| row.get(0),
    )?)
}

fn automatic_due(c: &Connection, s: &mut StoreSettings, now: i64) -> Result<bool> {
    let mut changed = false;
    if s.last_sync_status == "syncing" {
        if sync_running(c)? {
            return Ok(false);
        }
        s.last_sync_status = "interrupted".into();
        s.last_sync_message = "Previous synchronization was interrupted".into();
        changed = true;
    }
    let enabled = s.auto_sync_interval_hours > 0 && s.consecutive_failures < AUTO_SYNC_MAX_FAILURES;
    if enabled && s.next_auto_sync_at <= 0 {
        s.next_auto_sync_at =
            compute_next_auto_sync(now, s.auto_sync_interval_hours, s.consecutive_failures);
        changed = true;
    }
    if changed {
        write(c, s)?;
    }
    Ok(enabled && now >= s.next_auto_sync_at)
}

/// The due check, task reservation and "syncing" transition all use the same row.
pub(crate) fn queue_sync(
    db: &Database,
    kind: SyncKind,
    actor: &str,
    ip: &str,
) -> Result<Option<SyncJob>> {
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let mut s = read(&tx)?;
        if kind == SyncKind::Scheduled && !automatic_due(&tx, &mut s, Timestamp::now().as_second())?
        {
            tx.commit()?;
            return Ok(None);
        }
        let Some(task_id) = runner::queue::insert(&tx, "appstore", kind.action(), "appstore")?
        else {
            return Ok(None);
        };
        s.last_sync_status = "syncing".into();
        write(&tx, &s)?;
        tx.commit()?;
        Ok(Some(SyncJob {
            archive: None,
            task_id,
            kind,
            repo_url: s.sync_repo_url,
            branch: s.sync_branch,
            actor: actor.into(),
            ip: ip.into(),
        }))
    })
}

pub(super) fn finish(
    db: &Database,
    job: &SyncJob,
    result: &Result<(String, String)>,
) -> Result<()> {
    let now = Timestamp::now().as_second();
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let mut s = read(&tx)?;
        s.last_sync_at = now;
        let scheduled = job.kind == SyncKind::Scheduled;
        s.last_sync_trigger = if scheduled { "auto" } else { "manual" }.into();
        s.last_sync_mode = job.kind.mode().into();
        // Local rescans and one-off repository overrides cannot prove that the
        // scheduled remote recovered, nor should they postpone its next run.
        let configured_remote = matches!(job.kind, SyncKind::Scheduled | SyncKind::Remote)
            && s.sync_branch == job.branch
            && s.sync_repo_url == job.repo_url;
        let automatic = configured_remote && scheduled && s.auto_sync_interval_hours > 0;
        let (status, line) = match result {
            Ok((commit, message)) => {
                s.last_sync_success_at = now;
                s.last_sync_status = "success".into();
                s.last_sync_commit.clone_from(commit);
                s.last_sync_message.clone_from(message);
                if configured_remote {
                    s.consecutive_failures = 0;
                }
                ("success", format!("[armilore] ✓ {message}\n"))
            }
            Err(err) => {
                let error = format!("{err:#}");
                if automatic {
                    s.consecutive_failures = s.consecutive_failures.saturating_add(1);
                    s.last_sync_status = "degraded".into();
                    s.last_sync_message = if s.consecutive_failures >= AUTO_SYNC_MAX_FAILURES {
                        format!(
                            "后台自动同步连续 {} 次失败，已自动暂停（{error}）",
                            s.consecutive_failures
                        )
                    } else {
                        format!("后台自动同步失败，将稍后重试（{error}）")
                    };
                } else {
                    s.last_sync_status = "failed".into();
                    s.last_sync_message.clone_from(&error);
                }
                let reason = if job.kind == SyncKind::Local {
                    "本地目录刷新失败"
                } else {
                    "同步失败"
                };
                ("failed", format!("[armilore] ✗ {reason}: {error}\n"))
            }
        };
        if automatic || (configured_remote && result.is_ok()) {
            s.next_auto_sync_at =
                compute_next_auto_sync(now, s.auto_sync_interval_hours, s.consecutive_failures);
        }
        write(&tx, &s)?;
        tx.execute(
            "UPDATE tasks SET status=?1,finished_at=?2,output=output || ?3 WHERE id=?4",
            params![status, now, line, job.task_id],
        )?;
        tx.commit()?;
        Ok(())
    })
}
