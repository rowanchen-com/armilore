//! Private destination reserved by a remote download or an archive task.
use super::{Session, Start, Upload, clean_path_str, create, lock_key, prepare_upload, storage};
use crate::{ops, state::AppState};
use anyhow::{Context, Result, ensure};
use std::{
    fs::{self, File, OpenOptions},
    path::Path,
};

/// Server-side transfers share the browser uploader's private staging and atomic
/// publish rules. An owner with no user ID cannot be resumed by the browser.
pub(in crate::files::transfer) struct OutputStage {
    upload: Upload,
    pub(in crate::files::transfer) preserve: bool,
    _lock: tokio::sync::OwnedMutexGuard<()>,
}

impl OutputStage {
    pub(in crate::files::transfer) fn create(
        state: &AppState,
        dir: String,
        name: String,
    ) -> Result<Self> {
        let id = uuid::Uuid::new_v4().to_string();
        let lock = ops::try_lock_resource(&lock_key(&id)).context("upload session busy")?;
        let upload = create(
            state,
            &id,
            "remote".to_owned(),
            Start {
                dir,
                name,
                source: None,
                size: 0,
                overwrite: false,
                revision: None,
            },
        )?;
        Ok(Self {
            upload,
            preserve: false,
            _lock: lock,
        })
    }

    pub(in crate::files::transfer) fn id(&self) -> Result<&str> {
        self.upload
            .dir
            .file_name()
            .and_then(|v| v.to_str())
            .context("missing output session")
    }

    pub(in crate::files::transfer) fn recover(
        state: &AppState,
        id: &str,
        target: &str,
    ) -> Result<Self> {
        let lock = ops::try_lock_resource(&lock_key(id)).context("output session busy")?;
        let (dir, session) =
            storage::load(state, id, "remote")?.context("missing output session")?;
        let upload = Upload { dir, session };
        let s = &upload.session;
        ensure!(
            s.binding.is_none() && s.original.is_none() && upload.target() == target,
            "output changed"
        );
        let staged = prepare_upload(state, &s.dir, &s.name, false, None)?;
        ensure!(
            clean_path_str(&staged.target) == target,
            "output directory moved"
        );
        Ok(Self {
            upload,
            preserve: false,
            _lock: lock,
        })
    }

    // Queued jobs reserve a name, but only running jobs hold an open file.
    pub(in crate::files::transfer) async fn open_async(&self) -> Result<File> {
        let dir = self.upload.dir.clone();
        let session = self.upload.session.clone();
        tokio::task::spawn_blocking(move || Self::open_data(&session, &dir)).await?
    }

    pub(in crate::files::transfer) fn open(&self) -> Result<File> {
        Self::open_data(&self.upload.session, &self.upload.dir)
    }

    fn open_data(session: &Session, dir: &Path) -> Result<File> {
        let payload = session.payload(dir)?;
        let mut options = OpenOptions::new();
        options.read(true).write(true);
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let file = options.open(payload.data())?;
        let meta = file.metadata()?;
        ensure!(meta.is_file(), "invalid download file");
        {
            use std::os::unix::fs::MetadataExt;
            ensure!(meta.nlink() == 1, "download file already linked");
        }
        Ok(file)
    }
    pub(in crate::files::transfer) fn target(&self) -> String {
        self.upload.target()
    }
    pub(in crate::files::transfer) fn publish(
        mut self,
        state: &AppState,
        written: &fs::Metadata,
        bytes: u64,
    ) -> Result<Option<String>> {
        self.preserve = false;
        let handle = self.open()?;
        self.upload.publish(state, bytes, Some(written))?;
        // Unlinking the staging name changes ctime. Bind the result to the
        // actual published inode, even if the path is replaced immediately.
        drop(self);
        Ok(handle
            .metadata()
            .ok()
            .and_then(|m| ops::file_revision(&m).ok()))
    }
}
impl Drop for OutputStage {
    fn drop(&mut self) {
        // A runtime shutdown can drop the worker at any await point. The next
        // startup claims opted-in jobs before the ordinary staging sweep.
        if self.preserve {
            return;
        }
        if let Err(e) = self
            .upload
            .session
            .cleanup(&self.upload.dir)
            .and_then(|_| fs::remove_dir_all(&self.upload.dir).map_err(anyhow::Error::from))
        {
            tracing::warn!("cannot clean output staging files: {e}");
        }
    }
}
