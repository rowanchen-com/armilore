//! File manager (Baota + 1Panel feature parity). Paths are confined to the file workspace
//! (`/` with full host access, else the panel root) and symbolic links are refused. Saves
//! are atomic and guarded by a content revision. Supports upload, streaming download,
//! recursive copy/move, chmod, safe archive compress/extract (with Zip-Slip & symlink
//! validation), and recovery copies under `panel/recovery`.

use crate::auth::sha256_hex;
use crate::state::AppState;
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

/// Largest text file that can be read or edited inline.
const LIMIT: usize = 2 * 1024 * 1024;
/// Largest binary file upload accepted by `POST /files/upload`.
pub const MAX_UPLOAD_BYTES: usize = 64 * 1024 * 1024;
/// Cap for recursive directory copy to prevent accidental disk exhaustion.
const MAX_COPY_BYTES: u64 = 256 * 1024 * 1024;
const MAX_COPY_ENTRIES: usize = 5_000;
const MAX_ARCHIVE_ENTRIES: usize = 5_000;

/// Serializes every change, so a revision check and its write cannot interleave.
static WRITER: Mutex<()> = Mutex::new(());

/// A file manager change. `path` is the recovery ID for `restore`.
#[derive(Deserialize)]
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

/// Removes the Windows `\\?\` extended-length verbatim prefix before returning paths to the UI.
fn clean_path_str(path: &Path) -> String {
    let raw = path.to_string_lossy();
    raw.strip_prefix(r"\\?\")
        .map(str::to_owned)
        .unwrap_or_else(|| raw.into_owned())
}

/// The workspace root and the recovery directory, both canonical.
fn roots(state: &AppState) -> Result<(PathBuf, PathBuf)> {
    let root = if state.full_host_access {
        PathBuf::from("/")
    } else {
        state.layout.root.canonicalize()?
    };
    fs::create_dir_all(&state.layout.recovery_dir)?;
    Ok((root, state.layout.recovery_dir.canonicalize()?))
}

/// Resolves an absolute path inside the workspace and outside the recovery directory. With
/// `create`, only the parent has to exist; otherwise the path must exist and not be a
/// symbolic link.
pub fn resolve(state: &AppState, raw: &str, create: bool) -> Result<PathBuf> {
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

fn format_mode(_meta: &fs::Metadata) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        format!("{:04o}", _meta.permissions().mode() & 0o777)
    }
    #[cfg(not(unix))]
    {
        "—".to_string()
    }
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
        if item.path().to_str().is_none() {
            continue;
        }
        let modified = meta
            .modified()
            .ok()
            .and_then(|ts| ts.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        rows.push(json!({
            "path": clean_path_str(&item.path()),
            "name": item.file_name().to_string_lossy(),
            "is_dir": meta.is_dir(),
            "size": meta.len(),
            "mode": format_mode(&meta),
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
        .map(clean_path_str)
        .unwrap_or_default();
    Ok(json!({
        "path": clean_path_str(&dir),
        "parent": parent,
        "supports_chmod": cfg!(unix),
        "entries": rows
    }))
}

/// A text file with its revision, the SHA-256 that a later save must present.
pub fn read(state: &AppState, raw: &str) -> Result<Value> {
    let path = resolve(state, raw, false)?;
    let content = text(&path)?;
    Ok(json!({
        "path": clean_path_str(&path),
        "revision": sha256_hex(&content),
        "size": content.len(),
        "content": content
    }))
}

/// Resolves a regular non-symlink file path ready for streaming download.
pub fn resolve_download(state: &AppState, raw: &str) -> Result<(PathBuf, String, u64)> {
    ensure!(!raw.trim().is_empty(), "path required");
    let path = resolve(state, raw, false)?;
    let meta = fs::symlink_metadata(&path)?;
    ensure!(meta.is_file(), "only regular files can be downloaded");
    let name = path
        .file_name()
        .context("invalid filename")?
        .to_string_lossy()
        .into_owned();
    Ok((path, name, meta.len()))
}

/// Writes an uploaded binary payload atomically into `dir/name`. Existing targets are
/// rejected unless `overwrite` is true, in which case the previous file is archived to
/// recovery before atomic replacement.
pub fn upload(
    state: &AppState,
    dir_raw: &str,
    filename: &str,
    bytes: &[u8],
    overwrite: bool,
) -> Result<Value> {
    ensure!(
        bytes.len() <= MAX_UPLOAD_BYTES,
        "uploaded file exceeds 64 MiB limit"
    );
    let staged = prepare_upload(state, dir_raw, filename, overwrite)?;
    save_copy(&staged.tmp, bytes)?;
    staged.commit(state)
}

pub(crate) struct StagedUpload {
    pub(crate) tmp: PathBuf,
    target: PathBuf,
    original: Option<fs::Metadata>,
}
impl Drop for StagedUpload {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.tmp);
    }
}

pub(crate) fn prepare_upload(
    state: &AppState,
    dir_raw: &str,
    filename: &str,
    overwrite: bool,
) -> Result<StagedUpload> {
    let name = filename.trim();
    ensure!(
        !name.is_empty()
            && name.len() <= 255
            && !matches!(name, "." | "..")
            && !name.contains(['/', '\\', '\0', ':'])
            && !name.chars().any(char::is_control),
        "invalid upload filename"
    );

    let (root, bin) = roots(state)?;
    let dir = resolve(state, dir_raw, false)?;
    ensure!(
        fs::symlink_metadata(&dir)?.is_dir(),
        "target is not a directory"
    );

    let target = dir.join(name);
    ensure!(
        target.starts_with(&root) && !target.starts_with(&bin),
        "outside file workspace"
    );

    let original = match fs::symlink_metadata(&target) {
        Ok(meta) => {
            ensure!(
                meta.is_file() && overwrite,
                "target exists or is not a regular file"
            );
            Some(meta)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let tmp = dir.join(format!(
        ".armilore-upload-{}",
        uuid::Uuid::new_v4().simple()
    ));
    Ok(StagedUpload {
        tmp,
        target,
        original,
    })
}

impl StagedUpload {
    pub(crate) fn commit(self, state: &AppState) -> Result<Value> {
        let _lock = WRITER
            .lock()
            .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
        let target = &self.target;
        let (_, bin) = roots(state)?;
        ensure!(
            resolve(state, &clean_path_str(target), true)? == *target,
            "upload directory changed"
        );
        let meta = self.tmp.symlink_metadata()?;
        ensure!(
            meta.is_file() && meta.len() <= MAX_UPLOAD_BYTES as u64,
            "invalid staged upload"
        );
        if let Some(before) = &self.original {
            let current = target.symlink_metadata()?;
            ensure!(
                current.is_file()
                    && before.len() == current.len()
                    && before.modified()? == current.modified()?,
                "file changed during upload"
            );
            #[cfg(unix)]
            {
                use std::os::unix::fs::{MetadataExt, PermissionsExt};
                ensure!(
                    before.dev() == current.dev() && before.ino() == current.ino(),
                    "file replaced during upload"
                );
                std::os::unix::fs::chown(&self.tmp, Some(current.uid()), Some(current.gid()))?;
                fs::set_permissions(
                    &self.tmp,
                    fs::Permissions::from_mode(current.mode() & 0o777),
                )?;
            }
            // Keep the original in place until the final same-directory atomic replacement.
            keep_copy(&bin, target)?;
            fs::rename(&self.tmp, target)?;
        } else {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&self.tmp, fs::Permissions::from_mode(0o644))?;
            }
            // Linking never overwrites a file created by a concurrent writer.
            fs::hard_link(&self.tmp, target)?;
        }
        Ok(
            json!({"path":clean_path_str(target),"name":target.file_name().unwrap_or_default().to_string_lossy(),"size":meta.len()}),
        )
    }
}

fn keep_copy(bin: &Path, path: &Path) -> Result<()> {
    fs::create_dir_all(bin)?;
    ensure!(bin.symlink_metadata()?.is_dir(), "invalid recovery path");
    let id = uuid::Uuid::new_v4().to_string();
    let dir = bin.join(&id);
    fs::create_dir(&dir)?;
    let result = (|| -> Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
        }
        copy_regular(path, &dir.join("data"))?;
        let info =
            json!({"id":id,"path":path,"time":jiff::Timestamp::now().as_second(),"history":false});
        save_copy(&dir.join("meta.json"), &serde_json::to_vec(&info)?)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(dir.join("data"));
        let _ = fs::remove_file(dir.join("meta.json"));
        let _ = fs::remove_dir(dir);
    }
    result
}

fn copy_regular(src: &Path, dest: &Path) -> Result<()> {
    let mut reader = fs::File::open(src)?;
    let meta = reader.metadata()?;
    ensure!(meta.is_file(), "regular file required");
    let mut opts = fs::OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut writer = opts.open(dest)?;
    ensure!(
        std::io::copy(&mut reader, &mut writer)? == meta.len(),
        "file size changed while copying"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        std::os::unix::fs::chown(dest, Some(meta.uid()), Some(meta.gid()))?;
        writer.set_permissions(fs::Permissions::from_mode(meta.mode() & 0o777))?;
    }
    writer.sync_all()?;
    Ok(())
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
        "time": jiff::Timestamp::now().as_second(),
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

fn copy_recursive(
    src: &Path,
    dst: &Path,
    bin: &Path,
    total_bytes: &mut u64,
    total_entries: &mut usize,
) -> Result<()> {
    let meta = fs::symlink_metadata(src)?;
    ensure!(!meta.file_type().is_symlink(), "cannot copy symbolic links");
    ensure!(!src.starts_with(bin), "cannot copy recovery directory");
    *total_entries += 1;
    ensure!(
        *total_entries <= MAX_COPY_ENTRIES,
        "too many entries to copy (max {MAX_COPY_ENTRIES})"
    );

    if meta.is_file() {
        *total_bytes = total_bytes.saturating_add(meta.len());
        ensure!(
            *total_bytes <= MAX_COPY_BYTES,
            "copy exceeds 256 MiB safety limit"
        );
        fs::copy(src, dst)?;
        return Ok(());
    }
    if meta.is_dir() {
        fs::create_dir(dst)?;
        for child in fs::read_dir(src)? {
            let child = child?;
            let child_src = child.path();
            if child_src == bin {
                continue;
            }
            let child_dst = dst.join(child.file_name());
            copy_recursive(&child_src, &child_dst, bin, total_bytes, total_entries)?;
        }
        return Ok(());
    }
    bail!("unsupported file type")
}

pub fn parse_octal_mode(raw: &str) -> Result<u32> {
    let trimmed = raw.trim();
    ensure!(
        (3..=4).contains(&trimmed.len()) && trimmed.bytes().all(|b| (b'0'..=b'7').contains(&b)),
        "mode must be 3 or 4 octal digits (e.g. 644 or 0755)"
    );
    let mode = u32::from_str_radix(trimmed, 8)?;
    ensure!(
        mode <= 0o777,
        "special setuid/setgid/sticky bits are not allowed"
    );
    Ok(mode)
}

/// Rejects absolute paths, drive prefixes, and `..` traversal components inside an archive.
pub fn validate_archive_member_path(member: &str) -> Result<()> {
    let trimmed = member.trim();
    ensure!(!trimmed.is_empty(), "empty archive entry");
    ensure!(
        !trimmed.starts_with('/') && !trimmed.starts_with('\\'),
        "archive contains absolute path: {trimmed}"
    );
    let normalized = trimmed.replace('\\', "/");
    if normalized.as_bytes().get(1) == Some(&b':') {
        bail!("archive contains Windows drive path: {trimmed}");
    }
    for seg in normalized.split('/') {
        ensure!(
            seg != "..",
            "archive contains path traversal (..): {trimmed}"
        );
    }
    Ok(())
}

/// Rejects symlink (`l`), hardlink (`h`), and special device (`c`, `b`, `p`) lines in `tar -tvf`.
pub fn validate_tar_verbose_line(line: &str) -> Result<()> {
    let first = line.chars().next().unwrap_or(' ');
    ensure!(
        matches!(first, '-' | 'd'),
        "archive contains disallowed entry type '{first}' (symlinks/devices are blocked)"
    );
    Ok(())
}

fn compress_entry(src: &Path, dst: &Path, format: &str) -> Result<()> {
    let parent = src.parent().context("source has no parent directory")?;
    let name = src
        .file_name()
        .context("invalid source name")?
        .to_string_lossy()
        .into_owned();
    let fmt = if format.trim().eq_ignore_ascii_case("zip") {
        "zip"
    } else {
        "tar.gz"
    };

    let output = if fmt == "zip" {
        if cfg!(windows) {
            Command::new("tar")
                .arg("-a")
                .arg("-cf")
                .arg(dst)
                .arg("-C")
                .arg(parent)
                .arg(&name)
                .output()
                .context("failed to execute tar for zip archive")?
        } else {
            match Command::new("zip")
                .arg("-rq")
                .arg(dst)
                .arg(&name)
                .current_dir(parent)
                .output()
            {
                Ok(out) => out,
                Err(_) => Command::new("tar")
                    .arg("-a")
                    .arg("-cf")
                    .arg(dst)
                    .arg("-C")
                    .arg(parent)
                    .arg(&name)
                    .output()
                    .context("neither zip nor bsdtar is installed")?,
            }
        }
    } else {
        Command::new("tar")
            .arg("-czf")
            .arg(dst)
            .arg("-C")
            .arg(parent)
            .arg(&name)
            .output()
            .context("failed to execute tar")?
    };

    if !output.status.success() {
        let _ = fs::remove_file(dst);
        bail!(
            "archive creation failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    Ok(())
}

fn extract_archive(archive: &Path, dest_dir: &Path) -> Result<()> {
    ensure!(
        fs::symlink_metadata(archive)?.is_file(),
        "archive is not a regular file"
    );
    ensure!(
        fs::symlink_metadata(dest_dir)?.is_dir(),
        "destination is not a directory"
    );

    let lower = archive
        .file_name()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    ensure!(
        lower.ends_with(".tar.gz")
            || lower.ends_with(".tgz")
            || lower.ends_with(".tar")
            || lower.ends_with(".zip"),
        "supported archive formats are .tar.gz, .tgz, .tar, and .zip"
    );

    // 1. Pre-inspect member names to block Zip-Slip (`..` or absolute paths).
    let list_out = Command::new("tar")
        .arg("-tf")
        .arg(archive)
        .output()
        .context("failed to inspect archive with tar")?;
    ensure!(
        list_out.status.success(),
        "failed to read archive entries: {}",
        String::from_utf8_lossy(&list_out.stderr).trim()
    );
    let members = String::from_utf8_lossy(&list_out.stdout);
    let mut count = 0usize;
    for line in members.lines().filter(|l| !l.trim().is_empty()) {
        count += 1;
        ensure!(
            count <= MAX_ARCHIVE_ENTRIES,
            "archive contains too many entries (max {MAX_ARCHIVE_ENTRIES})"
        );
        validate_archive_member_path(line)?;
    }

    // 2. Pre-inspect verbose mode flags to block symlinks / hardlinks / special devices.
    let verbose_out = Command::new("tar")
        .arg("-tvf")
        .arg(archive)
        .output()
        .context("failed to verify archive metadata")?;
    ensure!(
        verbose_out.status.success(),
        "failed to verify archive metadata"
    );
    for line in String::from_utf8_lossy(&verbose_out.stdout)
        .lines()
        .filter(|l| !l.trim().is_empty())
    {
        validate_tar_verbose_line(line)?;
    }

    // 3. Extract safely into validated destination directory.
    let extract_out = Command::new("tar")
        .arg("-xf")
        .arg(archive)
        .arg("-C")
        .arg(dest_dir)
        .output()
        .context("failed to extract archive")?;
    ensure!(
        extract_out.status.success(),
        "archive extraction failed: {}",
        String::from_utf8_lossy(&extract_out.stderr).trim()
    );
    Ok(())
}

/// Applies one change: `mkdir`, `create`, `save`, `rename`, `copy`, `move`, `chmod`,
/// `compress`, `extract`, `delete` (needs `confirm`), or `restore`.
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
            let data = folder.join("data");
            if let Err(e) = fs::rename(&data, &target) {
                if e.kind() != std::io::ErrorKind::CrossesDevices
                    || !data.symlink_metadata()?.is_file()
                {
                    return Err(e.into());
                }
                let tmp =
                    target.with_file_name(format!(".armilore-restore-{}", uuid::Uuid::new_v4()));
                let result = copy_regular(&data, &tmp)
                    .and_then(|_| fs::hard_link(&tmp, &target).context("publish restored file"));
                let _ = fs::remove_file(tmp);
                result?;
                fs::remove_file(data)?;
            }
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
        "rename" | "move" => {
            let target = resolve(state, &req.target, true)?;
            ensure!(
                !target.starts_with(&path),
                "cannot move a folder inside itself"
            );
            ensure!(
                matches!(fs::symlink_metadata(&target), Err(e) if e.kind()==std::io::ErrorKind::NotFound),
                "destination exists"
            );
            if fs::rename(&path, &target).is_err() {
                // Cross-filesystem fallback: recursive copy then remove source.
                let mut bytes = 0u64;
                let mut entries = 0usize;
                copy_recursive(&path, &target, &bin, &mut bytes, &mut entries)?;
                if fs::symlink_metadata(&path)?.is_dir() {
                    fs::remove_dir_all(&path)?;
                } else {
                    fs::remove_file(&path)?;
                }
            }
        }
        "copy" => {
            let target = resolve(state, &req.target, true)?;
            ensure!(
                !target.starts_with(&path),
                "cannot copy a folder inside itself"
            );
            ensure!(
                matches!(fs::symlink_metadata(&target), Err(e) if e.kind()==std::io::ErrorKind::NotFound),
                "destination exists"
            );
            let mut bytes = 0u64;
            let mut entries = 0usize;
            copy_recursive(&path, &target, &bin, &mut bytes, &mut entries)?;
        }
        "chmod" => {
            let mode = parse_octal_mode(&req.mode)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&path, fs::Permissions::from_mode(mode))?;
            }
            #[cfg(not(unix))]
            {
                let _ = mode;
                bail!("changing POSIX file permissions requires a Linux host");
            }
        }
        "compress" => {
            let fmt = if req.format.trim().eq_ignore_ascii_case("zip") {
                "zip"
            } else {
                "tar.gz"
            };
            let target_raw = if req.target.trim().is_empty() {
                let base = path
                    .file_name()
                    .context("invalid filename")?
                    .to_string_lossy();
                let ext = if fmt == "zip" { "zip" } else { "tar.gz" };
                path.with_file_name(format!("{base}.{ext}"))
                    .to_string_lossy()
                    .into_owned()
            } else {
                req.target.clone()
            };
            let dst = resolve(state, &target_raw, true)?;
            ensure!(
                matches!(fs::symlink_metadata(&dst), Err(e) if e.kind()==std::io::ErrorKind::NotFound),
                "archive destination already exists"
            );
            compress_entry(&path, &dst, fmt)?;
        }
        "extract" => {
            let dest_dir = if req.target.trim().is_empty() {
                path.parent().context("missing parent")?.to_path_buf()
            } else {
                resolve(state, &req.target, false)?
            };
            ensure!(
                dest_dir.starts_with(&root) && !dest_dir.starts_with(&bin),
                "outside workspace"
            );
            extract_archive(&path, &dest_dir)?;
        }
        "delete" => {
            ensure!(req.confirm, "confirmation required");
            keep(&bin, &path, None)?;
        }
        _ => anyhow::bail!("unsupported file action"),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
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
        let catalog = CatalogService::new(
            dir.path().join("apps"),
            dir.path().to_path_buf(),
            db.clone(),
        );
        let telemetry = TelemetryService::new(db.clone()).expect("telemetry initialization");
        let state = AppState {
            layout,
            config: Arc::new(RwLock::new(PanelConfig::default())),
            db,
            telemetry,
            catalog,
            dev_mode: true,
            tls_active: false,
            full_host_access: false,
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
        upload(
            &state,
            &sites_str,
            "hello.txt",
            b"armilore-file-test",
            false,
        )
        .unwrap();
        let uploaded = sites_dir.join("hello.txt");
        assert_eq!(fs::read_to_string(&uploaded).unwrap(), "armilore-file-test");

        // Reject duplicate without overwrite, allow with overwrite
        assert!(upload(&state, &sites_str, "hello.txt", b"v2", false).is_err());
        upload(&state, &sites_str, "hello.txt", b"v2", true).unwrap();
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
