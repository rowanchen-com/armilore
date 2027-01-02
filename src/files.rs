//! Workspace boundaries, text editing and serialized file mutations.

mod archive;
mod batch;
mod copy;
mod editor;
mod encoding;
mod favorites;
mod inspection;
mod listing;
mod permissions;
mod preview;
pub(crate) mod recovery;
mod search;
pub(crate) mod site_tree;
mod staging;
mod transfer;
mod walk;

use crate::state::AppState;
use anyhow::{Context, Result, ensure};
pub(crate) use archive::{
    Extraction, inspect_archive, validate_archive_member_path, validate_tar_verbose_line,
};
use archive::{ExtractionPlan, compress_entry};
pub(crate) use batch::{BatchRequest, BatchResult};
pub(crate) use editor::{EDIT_LIMIT, ReadText};
pub(crate) use favorites::{add_favorite, delete_favorite, list_favorites};
pub(crate) use inspection::{Inspection, checked_sha256, directory_size, properties};
pub(crate) use listing::Listing;
pub(crate) use permissions::{OwnershipRequest, apply_ownership};
pub(crate) use preview::{FindText, TextWindow};
use recovery::{Revision, keep};
pub(crate) use search::{Search, search_workspace};
use serde::Deserialize;
use serde_json::{Value, json};
pub(crate) use staging::Staging;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tokio::sync::Semaphore;
pub(crate) use transfer::{
    ChecksumMismatch, OutputJob, UploadQuery, compress, folders, remote, resolve_download,
    resumable, upload,
};

const MAX_SIZE_WALK: usize = 30_000;

// Metadata readers do not share permits with file transfers.
pub(crate) static DIRECTORY_SCANS: Semaphore = Semaphore::const_new(2);
pub(crate) static DIRECTORY_LISTINGS: Semaphore = Semaphore::const_new(2);
pub(crate) static FILE_PREVIEWS: Semaphore = Semaphore::const_new(2);

/// Serializes every change, so a revision check and its write cannot interleave.
static WRITER: Mutex<()> = Mutex::new(());

#[derive(Debug)]
pub(crate) struct RevisionConflict;

impl std::fmt::Display for RevisionConflict {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("file changed; review the latest revision before saving")
    }
}

impl std::error::Error for RevisionConflict {}

/// A file manager change. `path` is the recovery ID for `restore`.
#[derive(Default, Deserialize)]
pub struct EditRequest {
    pub action: String,
    pub path: String,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub revision: String,
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub confirm: bool,
}

fn clean_path_str(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// The workspace root and the recovery directory, both canonical.
fn roots(state: &AppState) -> Result<(PathBuf, PathBuf)> {
    let root = PathBuf::from("/");
    fs::create_dir_all(&state.layout.recovery_dir)?;
    ensure!(
        state.layout.recovery_dir.symlink_metadata()?.is_dir(),
        "invalid recovery directory"
    );
    Ok((root, state.layout.recovery_dir.canonicalize()?))
}

// Keep unfinished uploads, copies and extracted archives out of the workspace
// even with "show hidden files" enabled.
fn internal_entry(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| {
            n.strip_prefix(".armilore-upload-")
                .or_else(|| n.strip_prefix(".armilore-stage-"))
        })
        .is_some_and(|id| matches!(id.len(), 32 | 36) && uuid::Uuid::parse_str(id).is_ok())
}

/// Resolves an absolute path inside the workspace and outside the recovery directory. With
/// `create`, only the parent has to exist; otherwise the path must exist and not be a
/// symbolic link.
fn resolve(state: &AppState, raw: &str, create: bool) -> Result<PathBuf> {
    let (root, bin) = roots(state)?;
    let p = if raw.is_empty() {
        state.layout.root.clone()
    } else {
        PathBuf::from(raw)
    };
    ensure!(
        p.is_absolute() && !p.components().any(|c| matches!(c, Component::ParentDir)),
        "invalid path"
    );
    let path = if create {
        let parent = p.parent().context("no parent")?.canonicalize()?;
        parent.join(p.file_name().context("invalid name")?)
    } else {
        ensure!(
            !fs::symlink_metadata(&p)?.file_type().is_symlink(),
            "symbolic links cannot be opened"
        );
        p.canonicalize()?
    };
    ensure!(
        path.starts_with(root) && !path.starts_with(bin) && !path.ancestors().any(internal_entry),
        "outside file workspace"
    );
    Ok(path)
}

fn validate_filename(name: &str) -> Result<()> {
    ensure!(
        !name.is_empty()
            && name.len() <= 255
            && !internal_entry(Path::new(name))
            && !matches!(name, "." | "..")
            && !name.contains(['/', '\\', '\0', ':'])
            && !name.chars().any(char::is_control),
        "invalid filename"
    );
    Ok(())
}

pub(crate) fn resolve_mutation(state: &AppState, raw: &str, create: bool) -> Result<PathBuf> {
    ensure!(!raw.trim().is_empty(), "path required");
    let path = resolve(state, raw, create)?;
    let (root, bin) = roots(state)?;
    ensure!(
        path != root && !bin.starts_with(&path),
        "protected directory"
    );
    Ok(path)
}

/// Open for reading without following a replaced symlink or blocking on a FIFO.
fn open_regular(path: &Path) -> Result<fs::File> {
    Ok(crate::ops::reader::open(path)?)
}

pub(crate) fn open_shared(path: &Path) -> Result<fs::File> {
    let parent = path.parent().context("missing parent")?;
    let dir = if parent == Path::new("/") {
        staging::directory(parent)?
    } else {
        crate::sites::defaults::open_root(Path::new("/"), parent)?
    };
    open_regular(
        &crate::sites::defaults::pinned(&dir).join(path.file_name().context("missing name")?),
    )
}

fn identity(meta: &fs::Metadata) -> String {
    {
        use std::os::unix::fs::MetadataExt;
        format!("{}:{}", meta.dev(), meta.ino())
    }
}

fn format_mode(_meta: &fs::Metadata) -> String {
    {
        use std::os::unix::fs::PermissionsExt;
        format!("{:04o}", _meta.permissions().mode() & 0o7777)
    }
}

fn entry_info(path: &Path, meta: &fs::Metadata) -> Result<Value> {
    let modified = meta
        .modified()
        .ok()
        .and_then(|ts| ts.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (uid, gid) = {
        use std::os::unix::fs::MetadataExt;
        (meta.uid(), meta.gid())
    };
    // Metadata only. Listing a directory must never read file contents.
    Ok(json!({
        "revision": crate::ops::file_revision(meta)?,
        "uid":uid,"gid":gid,
        "path": clean_path_str(path),
        "name": path.file_name().unwrap_or_default().to_string_lossy(),
        "is_dir": meta.is_dir(),
        "size": meta.len(),
        "mode": format_mode(meta),
        "modified": modified
    }))
}

fn create_private(path: &Path) -> std::io::Result<fs::File> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
}

fn save_copy(path: &Path, data: &[u8]) -> Result<()> {
    let mut file = create_private(path)?;
    file.write_all(data)?;
    file.sync_all()?;
    Ok(())
}

/// Applies one change: `mkdir`, `create`, `save`, `rename`, `copy`, `move`, `chmod`,
/// `compress`, `extract`, `extract_into`, `delete` (needs `confirm`), or `restore`.
pub(crate) fn save_text(
    state: &AppState,
    req: &EditRequest,
    source: &str,
    encoding: &str,
) -> Result<String> {
    let _lock = WRITER
        .lock()
        .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
    let (_, bin) = roots(state)?;
    let path = resolve_mutation(state, &req.path, false)?;
    editor::save(&bin, &path, req, source, encoding)
}

pub fn edit(state: &AppState, req: &EditRequest) -> Result<()> {
    if matches!(req.action.as_str(), "extract" | "extract_into") {
        return ExtractionPlan::run_edit(state, req);
    }
    let _lock = WRITER
        .lock()
        .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
    let (_, bin) = roots(state)?;
    if req.action == "restore" {
        ensure!(req.confirm, "confirmation required");
        return recovery::restore(state, &bin, &req.path, &req.target).map(|_| ());
    }
    let path = resolve_mutation(
        state,
        &req.path,
        matches!(req.action.as_str(), "mkdir" | "create"),
    )?;
    if matches!(
        req.action.as_str(),
        "rename" | "move" | "copy" | "compress" | "delete" | "purge"
    ) && path.is_dir()
    {
        resumable::ensure_idle_subtree(state, &path)?;
    }
    if !req.revision.is_empty()
        && matches!(
            req.action.as_str(),
            "rename" | "move" | "copy" | "delete" | "purge"
        )
    {
        ensure!(
            crate::ops::file_revision(&path.symlink_metadata()?)? == req.revision,
            RevisionConflict
        );
    }
    match req.action.as_str() {
        "mkdir" => fs::create_dir(path)?,
        "create" => save_copy(&path, b"")?,
        "save" => {
            editor::save(&bin, &path, req, "UTF-8", "UTF-8")?;
        }
        "rename" | "move" | "copy" => {
            let target = resolve_mutation(state, &req.target, true)?;
            let moving_dir = req.action != "copy" && path.is_dir();
            copy::copy_or_move(&path, &target, req.action != "copy")?;
            if moving_dir {
                favorites::relocated(state, &path, &target);
            }
        }
        "chmod" => permissions::chmod(&path, &req.mode)?,
        "compress" => {
            let fmt = if req.format.trim().is_empty() {
                "tar.gz"
            } else {
                req.format.trim()
            };
            ensure!(fmt != "gz" || path.is_file(), "gzip requires a single file");
            let target_raw = if req.target.trim().is_empty() {
                let base = path
                    .file_name()
                    .context("invalid filename")?
                    .to_string_lossy();
                path.with_file_name(format!("{base}.{fmt}"))
                    .to_string_lossy()
                    .into_owned()
            } else {
                req.target.clone()
            };
            let dst = resolve_mutation(state, &target_raw, true)?;
            compress_entry(&path, &dst, fmt)?;
        }
        "delete" | "purge" => {
            ensure!(req.confirm, "confirmation required");
            let permanent = req.action == "purge";
            ensure!(
                !permanent || !req.revision.is_empty(),
                "permanent deletion requires a reviewed revision"
            );
            // Isolate the exact entry before unlinking. If cleanup fails it remains recoverable.
            let id = keep(&bin, &path, Revision::Delete)?;
            if permanent {
                recovery::purge_deleted(&bin, &id)?;
            }
        }
        _ => anyhow::bail!("unsupported file action"),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::archive::{validate_archive_member_path, validate_tar_verbose_line};
    use super::permissions::parse_octal_mode;
    use super::*;
    use crate::catalog::CatalogService;
    use crate::config::{Layout, PanelConfig};
    use crate::db::Database;
    use crate::telemetry::TelemetryService;
    use std::sync::{Arc, RwLock};

    struct TempTestDir(PathBuf);
    impl TempTestDir {
        fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "armilore-test-{prefix}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn test_state() -> (TempTestDir, AppState) {
        let dir = TempTestDir::new("files");
        let layout = Layout::new(dir.path());
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        let catalog = CatalogService::new(&layout, db.clone());
        let telemetry = TelemetryService::new(db.clone()).expect("telemetry initialization");
        let state = AppState {
            layout,
            config: Arc::new(RwLock::new(PanelConfig::default())),
            db,
            telemetry,
            catalog,
            listen_addr: ([127, 0, 0, 1], 18080).into(),
            panel_tls: None,
        };
        (dir, state)
    }

    #[test]
    fn validates_octal_modes_and_blocks_zip_slip_and_symlinks() {
        assert_eq!(parse_octal_mode("644").unwrap(), 0o644);
        assert_eq!(parse_octal_mode("0755").unwrap(), 0o755);
        assert!(parse_octal_mode("4755").is_err());
        assert!(parse_octal_mode("999").is_err());

        assert!(validate_archive_member_path("site/index.html").is_ok());
        assert!(validate_archive_member_path("../etc/passwd").is_err());
        assert!(validate_archive_member_path("foo/../../bar").is_err());
        assert!(validate_archive_member_path("/etc/passwd").is_err());
        assert!(validate_archive_member_path("C:\\Windows\\system.ini").is_err());

        assert!(validate_tar_verbose_line("-rw-r--r-- 0 root root 12 Jan 1 a.txt").is_ok());
        assert!(validate_tar_verbose_line("drwxr-xr-x 0 root root 0 Jan 1 dir/").is_ok());
        assert!(
            validate_tar_verbose_line("lrwxrwxrwx 0 root root 0 Jan 1 link -> /etc/shadow")
                .is_err()
        );
    }

    #[tokio::test]
    async fn upload_copy_move_compress_and_extract_roundtrip() {
        let (_dir, state) = test_state();
        let sites_dir = state.layout.sites_dir.clone();
        let sites_str = sites_dir.to_string_lossy().to_string();

        // 1. Upload
        let query = |revision: Option<String>, bytes: &[u8]| UploadQuery {
            dir: sites_str.clone(),
            name: "hello.txt".into(),
            sha256: Some(crate::auth::sha256_hex(bytes)),
            overwrite: revision.is_some(),
            revision,
        };
        upload(
            &state,
            query(None, b"armilore-file-test"),
            futures_util::stream::iter([Ok(b"armilore-file-test")]),
            None,
        )
        .await
        .unwrap();
        let uploaded = sites_dir.join("hello.txt");
        assert_eq!(fs::read_to_string(&uploaded).unwrap(), "armilore-file-test");

        // Reject duplicate without overwrite, allow with overwrite
        assert!(
            upload(
                &state,
                query(None, b"v2"),
                futures_util::stream::iter([Ok(b"v2")]),
                None,
            )
            .await
            .is_err()
        );
        upload(
            &state,
            query(
                Some(crate::ops::file_revision(&uploaded.symlink_metadata().unwrap()).unwrap()),
                b"v2",
            ),
            futures_util::stream::iter([Ok(b"v2")]),
            None,
        )
        .await
        .unwrap();
        assert_eq!(fs::read_to_string(&uploaded).unwrap(), "v2");

        // 2. Copy
        let copied = sites_dir.join("hello-copy.txt");
        edit(
            &state,
            &EditRequest {
                action: "copy".into(),
                path: uploaded.to_string_lossy().into(),
                target: copied.to_string_lossy().into(),
                content: String::new(),
                revision: String::new(),
                mode: String::new(),
                format: String::new(),
                confirm: false,
            },
        )
        .unwrap();
        assert_eq!(fs::read_to_string(&copied).unwrap(), "v2");

        // 3. Compress (.tar.gz) & Extract to subfolder
        let archive = sites_dir.join("bundle.tar.gz");
        edit(
            &state,
            &EditRequest {
                action: "compress".into(),
                path: uploaded.to_string_lossy().into(),
                target: archive.to_string_lossy().into(),
                content: String::new(),
                revision: String::new(),
                mode: String::new(),
                format: "tar.gz".into(),
                confirm: false,
            },
        )
        .unwrap();
        assert!(archive.is_file());

        let extract_dir = sites_dir.join("unpacked");
        fs::create_dir(&extract_dir).unwrap();
        edit(
            &state,
            &EditRequest {
                action: "extract".into(),
                path: archive.to_string_lossy().into(),
                target: extract_dir.to_string_lossy().into(),
                content: String::new(),
                revision: String::new(),
                mode: String::new(),
                format: String::new(),
                confirm: false,
            },
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(extract_dir.join("hello.txt")).unwrap(),
            "v2"
        );
    }
}
