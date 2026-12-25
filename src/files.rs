//! File manager. Paths are confined to the file workspace (`/` with full host access, else
//! the sites directory) and symbolic links are refused. Saves are atomic and guarded by a
//! content revision. Overwritten and deleted files are kept as recovery copies under
//! `panel/data/recovery`, which can be restored.

use crate::auth::sha256_hex;
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

/// Largest text file that can be read or saved.
const LIMIT: usize = 2 * 1024 * 1024;
/// Serializes every change, so a revision check and its write cannot interleave.
static WRITER: Mutex<()> = Mutex::new(());

/// A file manager change. `path` is the recovery ID for `restore`.
#[derive(Deserialize)]
pub struct EditRequest {
    pub action: String,
    pub path: String,
    #[serde(default)]
    target: String,
    #[serde(default)]
    content: String,
    #[serde(default)]
    revision: String,
    #[serde(default)]
    confirm: bool,
}

/// The workspace root and the recovery directory, both canonical.
fn roots(state: &AppState) -> Result<(PathBuf, PathBuf)> {
    let root = if state.full_host_access {
        PathBuf::from("/")
    } else {
        state.layout.sites_dir.canonicalize()?
    };
    Ok((root, state.layout.data_dir.canonicalize()?.join("recovery")))
}

/// Resolves an absolute path inside the workspace and outside the recovery directory. With
/// `create`, only the parent has to exist; otherwise the path must exist and not be a
/// symbolic link.
fn resolve(state: &AppState, raw: &str, create: bool) -> Result<PathBuf> {
    let (root, bin) = roots(state)?;
    let p = if raw.is_empty() {
        if state.full_host_access {
            state.layout.root.clone()
        } else {
            root.clone()
        }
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
        path.starts_with(root) && !path.starts_with(bin),
        "outside file workspace"
    );
    #[cfg(windows)]
    if let Some(name) = path.file_name() {
        ensure!(!name.to_string_lossy().contains(':'), "invalid filename");
    }
    Ok(path)
}

/// Reads a regular UTF-8 file of at most [`LIMIT`] bytes without NUL characters.
fn text(path: &Path) -> Result<String> {
    let metadata = fs::symlink_metadata(path)?;
    ensure!(
        metadata.is_file() && metadata.len() <= LIMIT as u64,
        "only regular UTF-8 files up to 2 MiB"
    );
    let mut value = String::new();
    fs::File::open(path)?
        .take((LIMIT + 1) as u64)
        .read_to_string(&mut value)?;
    ensure!(
        value.len() <= LIMIT && !value.contains('\0'),
        "invalid text file"
    );
    Ok(value)
}

/// Lists a directory, folders first, then by lower-cased name. The recovery directory and
/// entries that are neither files nor folders are left out.
pub fn list(state: &AppState, raw: &str) -> Result<Value> {
    let (root, bin) = roots(state)?;
    let dir = resolve(state, raw, false)?;
    let mut rows = Vec::new();
    for item in fs::read_dir(&dir)? {
        let item = item?;
        if item.path() == bin {
            continue;
        }
        let Ok(meta) = item.metadata() else { continue };
        if !meta.is_file() && !meta.is_dir() {
            continue;
        }
        let Some(full) = item.path().to_str().map(str::to_owned) else {
            continue;
        };
        let modified = meta
            .modified()
            .ok()
            .and_then(|ts| ts.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        rows.push(json!({
            "path": full,
            "name": item.file_name().to_string_lossy(),
            "is_dir": meta.is_dir(),
            "size": meta.len(),
            "modified": modified
        }));
    }
    rows.sort_by_cached_key(|row| {
        (
            !row["is_dir"].as_bool().unwrap_or(false),
            row["name"].as_str().unwrap_or("").to_lowercase(),
        )
    });
    let parent = dir
        .parent()
        .filter(|p| p.starts_with(&root))
        .unwrap_or(Path::new(""));
    Ok(json!({ "path": dir, "parent": parent, "entries": rows }))
}

/// A text file with its revision, the SHA-256 that a later save must present.
pub fn read(state: &AppState, raw: &str) -> Result<Value> {
    let path = resolve(state, raw, false)?;
    let content = text(&path)?;
    Ok(json!({
        "path": path,
        "revision": sha256_hex(&content),
        "size": content.len(),
        "content": content
    }))
}

/// Every valid recovery entry, newest first.
pub fn recovery_entries(state: &AppState) -> Result<Value> {
    let (_, bin) = roots(state)?;
    let mut rows = Vec::new();
    if bin.try_exists()? {
        for f in fs::read_dir(&bin)? {
            if let Ok(row) = entry(&bin, &f?.file_name().to_string_lossy()) {
                rows.push(row);
            }
        }
    }
    rows.sort_by_key(|r| std::cmp::Reverse(r["time"].as_i64()));
    Ok(json!(rows))
}

/// Writes `data` to a new owner-only file and syncs it.
fn save_copy(path: &Path, data: &[u8]) -> Result<()> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(path)?;
    file.write_all(data)?;
    file.sync_all()?;
    Ok(())
}

/// Stores a recovery entry: `old` content as a history copy, or, without it, the file itself
/// moved out of the workspace.
fn keep(bin: &Path, path: &Path, old: Option<&str>) -> Result<()> {
    fs::create_dir_all(bin)?;
    ensure!(fs::symlink_metadata(bin)?.is_dir(), "invalid recovery path");
    let id = uuid::Uuid::new_v4().to_string();
    let folder = bin.join(&id);
    fs::create_dir(&folder)?;
    let value = json!({
        "id": id,
        "path": path,
        "time": chrono::Utc::now().timestamp(),
        "history": old.is_some()
    });
    save_copy(&folder.join("meta.json"), &serde_json::to_vec(&value)?)?;
    let target = folder.join("data");
    if let Some(body) = old {
        save_copy(&target, body.as_bytes())?;
    } else {
        fs::rename(path, target).context("unable to move to recovery on this filesystem")?;
    }
    Ok(())
}

/// Reads and checks the metadata of the recovery entry `id`.
fn entry(bin: &Path, id: &str) -> Result<Value> {
    ensure!(
        uuid::Uuid::parse_str(id)?.to_string() == id,
        "invalid recovery ID"
    );
    let dir = bin.join(id);
    ensure!(
        fs::symlink_metadata(bin)?.is_dir() && fs::symlink_metadata(&dir)?.is_dir(),
        "invalid recovery directory"
    );
    let meta: Value = serde_json::from_str(&text(&dir.join("meta.json"))?)?;
    ensure!(
        meta["id"].as_str() == Some(id)
            && !fs::symlink_metadata(dir.join("data"))?
                .file_type()
                .is_symlink(),
        "invalid recovery entry"
    );
    Ok(meta)
}

/// Applies one change: `mkdir`, `create`, `save`, `rename`, `delete` (needs `confirm`) or
/// `restore`. A restored history copy is written next to the original as
/// `<name>.restored-<id prefix>`.
pub fn edit(state: &AppState, req: &EditRequest) -> Result<()> {
    let _lock = WRITER
        .lock()
        .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
    let (root, bin) = roots(state)?;
    if req.action == "restore" {
        let row = entry(&bin, &req.path)?;
        let folder = bin.join(&req.path);
        let target = resolve(state, row["path"].as_str().context("missing path")?, true)?;
        if row["history"].as_bool() == Some(true) {
            let name = target
                .file_name()
                .context("invalid filename")?
                .to_string_lossy();
            save_copy(
                &target.with_file_name(format!("{}.restored-{}", name, &req.path[..8])),
                text(&folder.join("data"))?.as_bytes(),
            )?;
        } else {
            ensure!(
                matches!(fs::symlink_metadata(&target), Err(e) if e.kind()==std::io::ErrorKind::NotFound),
                "destination already exists"
            );
            fs::rename(folder.join("data"), target)?;
            let _ = fs::remove_file(folder.join("meta.json"));
            let _ = fs::remove_dir(folder);
        }
        return Ok(());
    }
    ensure!(!req.path.is_empty(), "path required");
    let path = resolve(
        state,
        &req.path,
        matches!(req.action.as_str(), "mkdir" | "create"),
    )?;
    ensure!(
        path != root && !bin.starts_with(&path),
        "protected directory"
    );
    match req.action.as_str() {
        "mkdir" => fs::create_dir(path)?,
        "create" => save_copy(&path, b"")?,
        "save" => {
            ensure!(
                req.content.len() <= LIMIT && !req.content.contains('\0'),
                "invalid text file"
            );
            let old = text(&path)?;
            ensure!(
                sha256_hex(&old) == req.revision,
                "file changed; reopen before saving"
            );
            if old == req.content {
                return Ok(());
            }
            #[cfg(unix)]
            let meta = fs::symlink_metadata(&path)?;
            let tmp = path.with_file_name(format!(".armilore-{}", uuid::Uuid::new_v4()));
            let result = (|| -> Result<()> {
                save_copy(&tmp, req.content.as_bytes())?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::{MetadataExt, PermissionsExt};
                    ensure!(
                        meta.nlink() == 1 && meta.mode() & 0o7000 == 0,
                        "cannot replace linked or special files"
                    );
                    std::os::unix::fs::chown(&tmp, Some(meta.uid()), Some(meta.gid()))?;
                    fs::set_permissions(&tmp, fs::Permissions::from_mode(meta.mode() & 0o777))?;
                }
                ensure!(
                    sha256_hex(text(&path)?) == req.revision,
                    "file changed; reopen before saving"
                );
                keep(&bin, &path, Some(&old))?;
                fs::rename(&tmp, &path)?;
                Ok(())
            })();
            if result.is_err() {
                let _ = fs::remove_file(tmp);
            }
            result?;
        }
        "rename" => {
            let target = resolve(state, &req.target, true)?;
            ensure!(
                matches!(fs::symlink_metadata(&target), Err(e) if e.kind()==std::io::ErrorKind::NotFound),
                "destination exists"
            );
            fs::rename(path, target)?;
        }
        "delete" => {
            ensure!(req.confirm, "confirmation required");
            keep(&bin, &path, None)?;
        }
        _ => anyhow::bail!("unsupported file action"),
    }
    Ok(())
}
