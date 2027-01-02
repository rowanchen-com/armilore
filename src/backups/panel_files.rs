//! Optional, bounded companion table inside a standalone SQLite snapshot.
//! Names are logical identifiers, never paths provided by an archive.
use crate::{
    config::{Layout, PanelConfig},
    ops::FileBackup,
};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, params};
use std::{fs, io::Read, os::unix::fs::OpenOptionsExt, path::PathBuf};
const MAX_FILE: usize = 2 * 1024 * 1024;
const MAX_TOTAL: usize = 128 * 1024 * 1024;
const MAX_ENTRIES: usize = 16384;
const KEYS: [&str; 7] = [
    "agent",
    "schedule",
    "download",
    "terminal",
    "dns",
    "authority",
    "registry",
];

fn destination(layout: &Layout, name: &str) -> Option<PathBuf> {
    match name {
        "panel.json" => Some(layout.config_path()),
        "panel.crt" => Some(layout.panel_cert_path()),
        "panel.key" => Some(layout.panel_key_path()),
        _ if KEYS.iter().any(|id| name == format!("{id}-storage.key")) => {
            Some(layout.cert_dir().join(name))
        }
        _ => {
            let (id, ext) = name.strip_prefix("site-")?.split_once('.')?;
            (id.len() <= 19
                && !id.is_empty()
                && id.bytes().all(|b| b.is_ascii_digit())
                && matches!(ext, "pem" | "key"))
            .then(|| layout.site_cert_dir().join(name))
        }
    }
}

fn check_dirs(layout: &Layout) -> Result<()> {
    for dir in [
        layout
            .config_path()
            .parent()
            .context("missing configuration directory")?,
        layout.cert_dir(),
        layout.site_cert_dir(),
    ] {
        ensure!(
            dir.symlink_metadata()?.is_dir(),
            "invalid configuration directory"
        );
    }
    Ok(())
}

pub(super) fn include(layout: &Layout, db: &Connection) -> Result<()> {
    check_dirs(layout)?;
    let mut names = vec![
        "panel.json".to_owned(),
        "panel.crt".to_owned(),
        "panel.key".to_owned(),
    ];
    names.extend(KEYS.map(|key| format!("{key}-storage.key")));
    for file in fs::read_dir(layout.site_cert_dir())? {
        let name = file?.file_name().to_string_lossy().to_string();
        if name.starts_with("site-") && destination(layout, &name).is_some() {
            names.push(name);
            ensure!(names.len() <= MAX_ENTRIES, "too many certificate files")
        }
    }
    let tx = db.unchecked_transaction()?;
    tx.execute_batch(
        "CREATE TABLE panel_snapshot_files(name TEXT PRIMARY KEY, content BLOB NOT NULL)",
    )?;
    let mut total = 0;
    for name in names {
        let path = destination(layout, &name).context("unknown panel file")?;
        let file = match fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
            .open(path)
        {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            item => item?,
        };
        let meta = file.metadata()?;
        ensure!(
            meta.is_file() && meta.len() <= MAX_FILE as u64,
            "invalid panel file"
        );
        let mut bytes = Vec::new();
        file.take((MAX_FILE + 1) as u64).read_to_end(&mut bytes)?;
        total += bytes.len();
        ensure!(
            bytes.len() as u64 == meta.len() && total <= MAX_TOTAL,
            "panel files too large or changed"
        );
        tx.execute(
            "INSERT INTO panel_snapshot_files VALUES(?1,?2)",
            params![name, bytes],
        )?;
    }
    tx.commit()?;
    Ok(())
}

pub(super) fn extract(layout: &Layout, db: &Connection) -> Result<Vec<(PathBuf, Vec<u8>)>> {
    if !db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='panel_snapshot_files' AND type='table')",[],|row|row.get::<_,bool>(0))? {return Ok(Vec::new())}
    check_dirs(layout)?;
    let mut files = Vec::new();
    let mut total = 0;
    let mut stmt = db.prepare("SELECT name,length(content),content FROM panel_snapshot_files")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name = row.get_ref(0)?.as_str()?;
        ensure!(
            name.len() <= 128 && files.len() < MAX_ENTRIES,
            "invalid snapshot entry"
        );
        let path = destination(layout, name).context("unrecognized snapshot entry")?;
        let n = row.get::<_, usize>(1)?;
        ensure!(
            n <= MAX_FILE && total + n <= MAX_TOTAL,
            "panel file budget exceeded"
        );
        total += n;
        let bytes = row.get_ref(2)?.as_blob()?;
        ensure!(bytes.len() == n, "invalid snapshot content");
        if name == "panel.json" {
            serde_json::from_slice::<PanelConfig>(bytes)?.check_entrance()?;
        }
        if name.ends_with("-storage.key") {
            ensure!(n == 32, "invalid storage key")
        }
        files.push((path, bytes.to_owned()));
    }
    Ok(files)
}

pub(super) fn apply(files: &[(PathBuf, Vec<u8>)]) -> Result<FileBackup> {
    let paths = files.iter().map(|(p, _)| p.as_path()).collect::<Vec<_>>();
    let mut previous = FileBackup::capture_optional(&paths)?;
    let writes = files
        .iter()
        .map(|(p, b)| (p.as_path(), b.as_slice()))
        .collect::<Vec<_>>();
    if let Err(error) = previous.apply_writes(&writes) {
        previous.rollback()?;
        return Err(error);
    }
    Ok(previous)
}
