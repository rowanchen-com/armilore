//! Only generated names and numbered payloads are opened inside the private store.
pub(crate) mod library;
use super::{AppState, Files, InstalledAppConfig, Instance, Kind, MAX_FILE, Origin, read_file};
use crate::ops;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

const MAX_MANIFEST: u64 = 8 * 1024 * 1024;
const AUTO_LIMIT: usize = 20;

#[derive(Serialize, Deserialize)]
struct FileInfo {
    file: String,
    source: PathBuf,
    size: u64,
    sha256: String,
}
#[derive(Serialize, Deserialize)]
struct Manifest {
    schema: u8,
    task_id: Option<i64>,
    #[serde(default)]
    origin: Origin,
    #[serde(default)]
    created_at: i64,
    instance: Instance,
    files: Vec<FileInfo>,
}

#[derive(Serialize)]
pub(crate) struct Entry {
    kind: Kind,
    install_id: i64,
    package: String,
    instance_name: String,
    name: String,
    revision: String,
    created_at: i64,
    origin: Origin,
    task_id: Option<i64>,
    version: String,
    size: u64,
    files: usize,
}

fn valid_name(name: &str) -> bool {
    let Some((prefix, suffix)) = name.rsplit_once('-') else {
        return false;
    };
    prefix.len() == 15
        && prefix.bytes().enumerate().all(|(pos, b)| {
            if pos == 8 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
        && ((!suffix.is_empty()
            && suffix.len() <= 19
            && suffix.bytes().all(|b| b.is_ascii_digit()))
            || (suffix.len() == 32 && suffix.bytes().all(|b| b.is_ascii_hexdigit())))
}

fn check_dir(path: &Path) -> Result<()> {
    let meta = path.symlink_metadata()?;
    ensure!(meta.is_dir(), "unexpected configuration history path");
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(
            meta.uid() == 0 && meta.mode() & 0o077 == 0,
            "configuration history requires a private, root-owned directory"
        );
    }
    Ok(())
}

fn private_dir(path: &Path) -> std::io::Result<()> {
    let options = fs::DirBuilder::new();
    let options = {
        use std::os::unix::fs::DirBuilderExt;
        let mut builder = options;
        builder.mode(0o700);
        builder
    };
    options.create(path)
}

fn directory(state: &AppState, id: i64, create: bool) -> Result<Option<PathBuf>> {
    let mut path = state.layout.backup_dir.clone();
    ensure!(
        id > 0 && path.symlink_metadata()?.is_dir(),
        "invalid application backup directory"
    );
    for part in ["apps".to_owned(), id.to_string()] {
        path.push(part);
        if create {
            if let Err(e) = private_dir(&path)
                && e.kind() != std::io::ErrorKind::AlreadyExists
            {
                return Err(e.into());
            }
        } else if !path.try_exists()? {
            return Ok(None);
        }
        check_dir(&path)?;
    }
    Ok(Some(path))
}

fn inspect(
    root: &Path,
    name: &str,
    id: i64,
    cfg: Option<&InstalledAppConfig>,
) -> Result<(Entry, Manifest)> {
    ensure!(valid_name(name), "invalid configuration snapshot");
    let dir = root.join(name);
    check_dir(&dir)?;
    let path = dir.join("manifest.json");
    let bytes = read_file(&path, MAX_MANIFEST)?;
    let manifest: Manifest = serde_json::from_slice(&bytes)?;
    ensure!(
        matches!(manifest.schema, 1..=3) && (1..=10).contains(&manifest.files.len()),
        "unsupported snapshot format"
    );
    ensure!(
        manifest.instance.install_id == id && crate::catalog::valid_app_id(&manifest.instance.id),
        "invalid snapshot identity"
    );
    if let Some(cfg) = cfg {
        manifest.instance.check(cfg)?;
    }
    for (index, file) in manifest.files.iter().enumerate() {
        ensure!(
            file.file == format!("config-{index}") && file.size <= MAX_FILE,
            "invalid file in configuration snapshot"
        );
    }
    let created_at = if manifest.created_at > 0 {
        manifest.created_at
    } else {
        path.metadata()?
            .modified()?
            .duration_since(UNIX_EPOCH)?
            .as_secs() as i64
    };
    let entry = Entry {
        kind: manifest.instance.kind,
        install_id: id,
        package: manifest.instance.id.clone(),
        instance_name: manifest.instance.instance_name.clone(),
        name: name.to_owned(),
        revision: hex::encode(Sha256::digest(&bytes)),
        created_at,
        origin: manifest.origin,
        task_id: manifest.task_id,
        version: manifest.instance.version.clone(),
        size: manifest.files.iter().map(|file| file.size).sum(),
        files: manifest.files.len(),
    };
    Ok((entry, manifest))
}

pub(super) fn load(
    state: &AppState,
    cfg: &InstalledAppConfig,
    name: &str,
) -> Result<(Instance, Files, String)> {
    let root =
        directory(state, cfg.install_id, false)?.context("configuration history unavailable")?;
    let (entry, manifest) = inspect(&root, name, cfg.install_id, Some(cfg))?;
    let files = payloads(&root, name, manifest.files)?;
    Ok((manifest.instance, files, entry.revision))
}

fn verified_bytes(dir: &Path, file: &FileInfo) -> Result<Vec<u8>> {
    let data = read_file(&dir.join(&file.file), file.size)?;
    ensure!(
        data.len() as u64 == file.size && hex::encode(Sha256::digest(&data)) == file.sha256,
        "snapshot file did not pass verification"
    );
    Ok(data)
}

fn payloads(root: &Path, name: &str, records: Vec<FileInfo>) -> Result<Files> {
    let mut files = Files::new();
    let dir = root.join(name);
    for file in records {
        let data = verified_bytes(&dir, &file)?;
        ensure!(
            files
                .insert(file.source, String::from_utf8(data)?)
                .is_none(),
            "duplicate snapshot path"
        );
    }
    Ok(files)
}

#[derive(Serialize, Default)]
pub(crate) struct History {
    entries: Vec<Entry>,
    unavailable: usize,
}

fn list(state: &AppState, cfg: &InstalledAppConfig) -> Result<History> {
    read_history(state, cfg.install_id, Some(cfg))
}

pub(crate) fn list_kind(state: &AppState, cfg: &InstalledAppConfig, kind: Kind) -> Result<History> {
    let mut history = list(state, cfg)?;
    history.entries.retain(|entry| entry.kind == kind);
    Ok(history)
}

fn read_history(state: &AppState, id: i64, cfg: Option<&InstalledAppConfig>) -> Result<History> {
    let mut history = History::default();
    let Some(root) = directory(state, id, false)? else {
        return Ok(history);
    };
    for entry in fs::read_dir(&root)? {
        let name = entry?.file_name();
        let Some(name) = name.to_str().filter(|s| valid_name(s)) else {
            continue;
        };
        match inspect(&root, name, id, cfg) {
            Ok((entry, _)) => history.entries.push(entry),
            Err(_) => history.unavailable += 1,
        }
    }
    history.entries.sort_unstable_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.name.cmp(&a.name))
    });
    Ok(history)
}

fn remove(state: &AppState, cfg: &InstalledAppConfig, name: &str, revision: &str) -> Result<()> {
    delete_entry(state, cfg.install_id, Some(cfg), name, revision)
}

fn delete_entry(
    state: &AppState,
    id: i64,
    cfg: Option<&InstalledAppConfig>,
    name: &str,
    revision: &str,
) -> Result<()> {
    let root = directory(state, id, false)?.context("configuration history unavailable")?;
    let (entry, manifest) = inspect(&root, name, id, cfg)?;
    ensure!(entry.revision == revision, "configuration snapshot changed");
    let dir = root.join(name);
    // Automatic retention and uninstall only reclaim the original payloads.
    // An explicit, individually confirmed delete can discard a damaged record.
    if cfg.is_some() {
        for file in &manifest.files {
            verified_bytes(&dir, file)?;
        }
    }
    let mut expected: Vec<_> = manifest.files.iter().map(|f| dir.join(&f.file)).collect();
    expected.push(dir.join("manifest.json"));
    for item in fs::read_dir(&dir)? {
        let item = item?;
        ensure!(
            expected.contains(&item.path()) && item.file_type()?.is_file(),
            "unexpected content in configuration snapshot"
        );
    }
    for path in expected {
        if let Err(e) = fs::remove_file(&path)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            return Err(e.into());
        }
    }
    fs::remove_dir(dir)?;
    Ok(())
}

fn prune(state: &AppState, cfg: &InstalledAppConfig, kind: Kind, newest: &str) -> Result<()> {
    let history = list_kind(state, cfg, kind)?;
    let older = history
        .entries
        .iter()
        .filter(|e| e.name != newest && matches!(e.origin, Origin::Edit | Origin::Reconfigure));
    for entry in older.skip(AUTO_LIMIT - 1) {
        remove(state, cfg, &entry.name, &entry.revision)?;
    }
    Ok(())
}

pub(super) fn write(
    state: &AppState,
    cfg: &InstalledAppConfig,
    kind: Kind,
    origin: Origin,
    task_id: Option<i64>,
    files: &Files,
) -> Result<PathBuf> {
    ensure!(
        (1..=10).contains(&files.len()),
        "missing configuration files"
    );
    let root = directory(state, cfg.install_id, true)?.context("snapshot directory unavailable")?;
    let now = jiff::Timestamp::now();
    let name = format!(
        "{}-{}",
        now.strftime("%Y%m%d-%H%M%S"),
        uuid::Uuid::new_v4().simple()
    );
    let staged = root.join(format!(".stage-{}", uuid::Uuid::new_v4()));
    let dest = root.join(&name);
    private_dir(&staged)?;
    let saved = (|| -> Result<()> {
        let mut records = Vec::new();
        for (index, (source, body)) in files.iter().enumerate() {
            let file = format!("config-{index}");
            let data = body.as_bytes();
            let size = data.len() as u64;
            ensure!(size <= MAX_FILE, "configuration too large");
            ops::write_atomic(&staged.join(&file), data)?;
            let sha256 = hex::encode(Sha256::digest(data));
            ensure!(
                crate::backups::snapshots::digest(&staged.join(&file))? == sha256,
                "snapshot write verification failed"
            );
            records.push(FileInfo {
                file,
                source: source.clone(),
                size,
                sha256,
            });
        }
        let manifest = Manifest {
            schema: 3,
            task_id,
            origin,
            created_at: now.as_second(),
            instance: Instance::from(cfg, kind),
            files: records,
        };
        let data = serde_json::to_vec(&manifest)?;
        ensure!(
            data.len() as u64 <= MAX_MANIFEST,
            "configuration metadata too large"
        );
        let index = staged.join("manifest.json");
        ops::write_atomic(&index, &data)?;
        ensure!(
            read_file(&index, MAX_MANIFEST)? == data,
            "configuration metadata failed verification"
        );
        for (source, body) in files {
            ensure!(
                read_file(source, MAX_FILE)? == body.as_bytes(),
                "configuration changed during backup"
            );
        }
        ops::rename_exclusive(&staged, &dest)?;
        Ok(())
    })();
    if let Err(e) = saved {
        let _ = fs::remove_dir_all(&staged);
        return Err(e);
    }
    if matches!(origin, Origin::Edit | Origin::Reconfigure)
        && let Err(e) = prune(state, cfg, kind, &name)
    {
        tracing::warn!("automatic configuration history retention failed: {e}");
    }
    Ok(dest)
}
