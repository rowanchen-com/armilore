//! One immutable ledger selection for remote verification and retrieval.
//! Called under the backup lock, including scheduled cleanup.
use super::{StorageTarget, record_path, snapshots, storage};
use crate::{http_client::Download, state::AppState};
use anyhow::{Context, Result, ensure};
use rusqlite::params;
use std::{
    fs,
    path::{Path, PathBuf},
};

struct Staging(PathBuf);
impl Drop for Staging {
    fn drop(&mut self) {
        if let Err(e) = fs::remove_dir_all(&self.0) {
            tracing::warn!("backup staging cleanup {}: {e}", self.0.display());
        }
    }
}

pub(super) struct RemoteCopy {
    id: i64,
    scope: String,
    pub name: String,
    path: PathBuf,
    sha: String,
    size: u64,
    remote: String,
    pub target: StorageTarget,
}

impl RemoteCopy {
    pub fn load(state: &AppState, id: i64) -> Result<Self> {
        let (scope, name, storage_id, remote, size, sha) = state.db.with_conn(|c| {
            c.query_row(
                "SELECT scope,filename,storage_id,remote_path,size,sha256 FROM backup_records
                 WHERE id=?1 AND status='success' AND storage_id>0 AND remote_path<>'' AND size>0",
                [id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, u64>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                },
            )
            .context("missing registered cloud copy")
        })?;
        ensure!(
            sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit()),
            "invalid backup digest"
        );
        let target = storage::targets::load(&state.db, storage_id)?;
        let path = record_path(state, &scope, &name)?;
        Ok(Self {
            id,
            scope,
            name,
            path,
            sha,
            size,
            remote,
            target,
        })
    }

    pub fn confirm(&self, storage_id: i64, sha: &str) -> Result<()> {
        ensure!(
            self.target.id == storage_id && self.sha == sha,
            "backup selection changed"
        );
        Ok(())
    }

    fn checked(&self, state: &AppState, ok: bool, task: Option<i64>) -> Result<()> {
        const CHECK:&str="UPDATE backup_records SET remote_checked_at=unixepoch(),remote_check_ok=?2,
                  remote_check_task=coalesce(?7,(SELECT link.task_id FROM backup_task_records link
                      JOIN tasks t ON link.task_id=t.id AND t.status='running'
                      WHERE link.record_id=?1 AND t.action IN ('backup.restore','backup.retrieve') LIMIT 1))
                 WHERE id=?1 AND filename=?3 AND sha256=?4 AND storage_id=?5 AND remote_path=?6 AND status='success'";
        state.db.with_conn(|c| {
            let updated = c.execute(
                CHECK,
                params![
                    self.id,
                    ok,
                    self.name,
                    self.sha,
                    self.target.id,
                    self.remote,
                    task
                ],
            )?;
            ensure!(updated == 1, "cloud copy changed");
            Ok(())
        })
    }

    async fn read(&self, state: &AppState, dest: Download<'_>) -> Result<()> {
        storage::download_backup(
            state.layout.cert_dir(),
            &self.target,
            &self.remote,
            &self.name,
            dest,
            self.size,
        )
        .await
    }

    // OpenSSH SFTP needs a seekable output file. It shares the same private
    // staging and exact-length checks with retrieval, including error cleanup.
    async fn stage(&self, state: &AppState) -> Result<Staging> {
        let parent = self.path.parent().context("missing backup directory")?;
        ensure!(
            state.layout.backup_dir.symlink_metadata()?.is_dir(),
            "invalid backup directory"
        );
        if !parent.try_exists()? {
            fs::create_dir(parent)?;
        }
        ensure!(parent.symlink_metadata()?.is_dir(), "invalid backup folder");
        let dir = parent.canonicalize()?;
        let size = self.size;
        let space =
            tokio::task::spawn_blocking(move || crate::ops::archive_space(&dir, size)).await??;
        ensure!(space.sufficient, "insufficient space to stage cloud backup");
        let tmp = parent.join(format!(".retrieve-{}", uuid::Uuid::new_v4().simple()));
        let mut builder = fs::DirBuilder::new();
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&tmp)?;
        let stage = Staging(tmp);
        let path = stage.0.join("payload");
        self.read(state, Download::File(&path)).await?;
        let sha = self.sha.clone();
        tokio::task::spawn_blocking(move || {
            let meta = path.symlink_metadata()?;
            ensure!(
                meta.is_file() && meta.len() == size,
                "cloud backup size mismatch"
            );
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
            }
            ensure!(
                snapshots::digest(&path)? == sha,
                "cloud backup checksum mismatch"
            );
            Ok(stage)
        })
        .await?
    }

    pub async fn verify(&self, state: &AppState, task: i64) -> Result<()> {
        let check = if self.target.kind == "sftp" {
            self.stage(state).await.map(drop)
        } else {
            self.read(state, Download::Verify(&self.sha)).await
        };
        self.checked(state, check.is_ok(), Some(task))?;
        check
    }
}

// Native recipes publish a private digest next to the archive. A cloud copy
// stores the payload only. Recreate the digest from the verified ledger.
pub(super) fn native_checksum(path: &Path, sha: &str) -> Result<Option<PathBuf>> {
    let file = path.with_added_extension("sha256");
    match file.symlink_metadata() {
        Ok(meta) => {
            ensure!(
                meta.is_file()
                    && meta.len() == 65
                    && fs::read(&file)? == format!("{sha}\n").as_bytes(),
                "native backup checksum file changed"
            );
            Ok(Some(file))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn publish_download(copy: &RemoteCopy, payload: &Path) -> Result<()> {
    let exists = match copy.path.symlink_metadata() {
        Ok(meta) => {
            ensure!(meta.is_file(), "invalid local backup");
            true
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(e) => return Err(e.into()),
    };
    if exists {
        ensure!(
            snapshots::digest(&copy.path)? == copy.sha,
            "local copy differs; preserve or move it before retrieving"
        );
    }
    let mut published = None;
    if copy.scope == "native_database" && native_checksum(&copy.path, &copy.sha)?.is_none() {
        use std::io::Write;
        let stage = payload.with_file_name("checksum");
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true);
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&stage)?;
        writeln!(file, "{}", copy.sha)?;
        file.sync_all()?;
        drop(file);
        let file = copy.path.with_added_extension("sha256");
        fs::hard_link(stage, &file)?;
        published = Some((file.clone(), file.symlink_metadata()?));
    }
    // Publish without overwriting a file created while the download ran.
    if !exists && let Err(error) = fs::hard_link(payload, &copy.path) {
        if let Some((file, before)) = published
            && !copy.path.try_exists()?
            && crate::ops::metadata_unchanged(&before, &file.symlink_metadata()?)?
        {
            fs::remove_file(file)?;
        }
        return Err(error.into());
    }
    Ok(())
}

pub(super) async fn retrieve(state: &AppState, id: i64) -> Result<()> {
    let copy = RemoteCopy::load(state, id)?;
    let result = copy.stage(state).await;
    copy.checked(state, result.is_ok(), None)?;
    let stage = result?;
    let state = state.clone();
    const RESET: &str =
        "UPDATE backup_records SET local_released_at=0 WHERE id=?1 AND sha256=?2 AND filename=?3";
    tokio::task::spawn_blocking(move || {
        let path = stage.0.join("payload");
        fs::File::open(&path)?.sync_all()?;
        if copy.scope == "panel" {
            snapshots::import_snapshot(&state, &copy.name, &path, &copy.sha)?;
        } else {
            publish_download(&copy, &path)?;
        }
        state.db.with_conn(|c| {
            ensure!(
                c.execute(RESET, params![id, copy.sha, copy.name])? == 1,
                "backup selection changed"
            );
            Ok(())
        })
    })
    .await?
}

// Only a fresh read of this exact remote object authorizes a local release.
// A previous verification is display history, never a deletion permit.
impl RemoteCopy {
    fn eligible(&self, state: &AppState, owner: i64) -> Result<()> {
        super::restore::ensure_deletable(state, self.id, Some(owner))?;
        state.db.with_conn(|c|{
            let safe:bool=c.query_row(
                "SELECT EXISTS(SELECT 1 FROM backup_records b
                   WHERE b.id=?1 AND b.filename=?2 AND b.storage_id=?3 AND b.remote_path=?4 AND b.sha256=?5
                    AND b.status='success' AND b.resume_failed=0 AND b.restore_state NOT IN ('applying','failed','interrupted','files_recovered')
                    AND NOT EXISTS(SELECT 1 FROM backup_records p WHERE p.safety_id=b.id)
                    AND NOT EXISTS(SELECT 1 FROM backup_records d WHERE d.filename=b.filename AND d.id<>b.id)
                    AND (b.scope<>'panel' OR EXISTS(SELECT 1 FROM backup_artifacts a
                         WHERE a.name=b.filename AND a.digest=b.sha256 AND a.schedule_id=0)))",
                params![self.id,self.name,self.target.id,self.remote,self.sha],|row|row.get(0))?;
            ensure!(safe,"local backup is protected or its selection changed");
            Ok(())
        })
    }

    pub async fn release(
        &self,
        state: &AppState,
        owner: i64,
        policy: Option<(i64, i64)>,
    ) -> Result<()> {
        self.eligible(state, owner)?;
        let before = self.path.symlink_metadata()?;
        ensure!(
            before.is_file() && before.len() == self.size,
            "local backup changed; keeping it"
        );
        super::jobs::append_stage(state, owner, "checking_remote", &self.name)?;
        self.verify(state, owner).await?;
        verify_local(&self.path, &self.sha).await?;

        // A long read-back must not block schedule edits. Recheck the exact
        // revision after it finishes, before unlinking anything.
        let _guard = if let Some((schedule, revision)) = policy {
            let guard = crate::ops::lock_resource("schedules").await;
            let active:bool=state.db.with_conn(|c|Ok(c.query_row(
                "SELECT EXISTS(SELECT 1 FROM schedules s JOIN backup_records b ON b.schedule_id=s.id
                 WHERE s.id=?1 AND s.revision=?2 AND s.enabled=1 AND b.id=?3 AND s.storage_id=b.storage_id
                  AND s.action='object_backup' AND s.local_retain>=0)",
                params![schedule,revision,self.id],|r|r.get(0))?))?;
            ensure!(active, "retention policy changed; local backup kept");
            Some(guard)
        } else {
            None
        };
        self.eligible(state, owner)?;
        unlink(
            state,
            &self.scope,
            &self.name,
            &self.path,
            &before,
            &self.sha,
        )?;
        state.db.with_conn(|c|{
            ensure!(c.execute("UPDATE backup_records SET local_released_at=unixepoch() WHERE id=?1 AND filename=?2 AND sha256=?3",
                params![self.id,self.name,self.sha])?==1,"backup record changed");
            Ok(())
        })?;
        if policy.is_some() {
            let _ = super::jobs::append_stage(state, owner, "released", &self.name);
        }
        Ok(())
    }
}

pub(super) async fn verify_local(path: &Path, expected: &str) -> Result<()> {
    let file = path.to_owned();
    let actual = tokio::task::spawn_blocking(move || snapshots::digest(&file)).await??;
    ensure!(
        actual == expected,
        "local checksum differs; keeping local backup"
    );
    Ok(())
}

pub(super) fn unlink(
    state: &AppState,
    scope: &str,
    name: &str,
    path: &Path,
    before: &fs::Metadata,
    sha: &str,
) -> Result<()> {
    ensure!(
        record_path(state, scope, name)? == path
            && crate::ops::metadata_unchanged(before, &path.symlink_metadata()?)?,
        "local file changed during verification"
    );
    if scope == "panel" {
        snapshots::delete_snapshot(state, name, &crate::ops::file_revision(before)?)
    } else {
        let checksum = if scope == "native_database" {
            native_checksum(path, sha)?
        } else {
            None
        };
        fs::remove_file(path)?;
        if let Some(file) = checksum {
            fs::remove_file(file)?;
        }
        Ok(())
    }
}
