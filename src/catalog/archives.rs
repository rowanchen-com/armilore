//! Local archives produced by an installed recipe. The restore field defines
//! which files are selectable, regardless of database or service type.
use super::{AppPackage, actions::compile_field_pattern};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{fs, path::Path, time::UNIX_EPOCH};

#[derive(Serialize)]
pub(crate) struct Archive {
    name: String,
    size: u64,
    modified: u64,
    revision: String,
    sha256: String,
}

fn eligible(meta: &fs::Metadata) -> bool {
    {
        use std::os::unix::fs::MetadataExt;
        if meta.uid() != 0 || meta.mode() & 0o7777 != 0o600 {
            return false;
        }
    }
    meta.is_file()
}

struct Selector<'a> {
    dir: &'a Path,
    prefix: String,
    pattern: regex_automata::meta::Regex,
    install_id: i64,
}

impl<'a> Selector<'a> {
    fn new(pkg: &AppPackage, dir: &'a Path, install_id: i64) -> Result<Option<Self>> {
        let Some(pattern) = pkg
            .actions
            .iter()
            .find(|a| a.id == "restore")
            .and_then(|a| a.fields.iter().find(|f| f.key == "archive"))
            .and_then(|f| f.pattern.as_deref())
        else {
            return Ok(None);
        };
        ensure!(dir.symlink_metadata()?.is_dir(), "invalid backup directory");
        Ok(Some(Self {
            dir,
            install_id,
            prefix: format!("{}-", pkg.id),
            pattern: compile_field_pattern("archive", pattern)?,
        }))
    }

    fn verify(&self, name: &str, revision: &str) -> Result<()> {
        let archive = self
            .inspect(name)?
            .context("backup no longer available for this application")?;
        ensure!(
            archive.revision == revision,
            "backup changed since selection; refresh and select it again"
        );
        Ok(())
    }

    fn inspect(&self, name: &str) -> Result<Option<Archive>> {
        if name.len() > 180
            || !name.starts_with(&self.prefix)
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
            || !self.pattern.is_match(name)
        {
            return Ok(None);
        }
        let meta = match self.dir.join(name).symlink_metadata() {
            Ok(m) if eligible(&m) && m.len() > 0 => m,
            Ok(_) => return Ok(None),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        self.describe(name, &meta)
    }

    fn describe(&self, name: &str, meta: &fs::Metadata) -> Result<Option<Archive>> {
        let modified = meta
            .modified()?
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        // This is a selection revision, not an integrity check. The recipe
        // verifies the content checksum just before importing the dump.
        let mut hash = Sha256::new();
        hash.update(self.install_id.to_le_bytes());
        hash.update(name.as_bytes());
        hash.update(meta.len().to_le_bytes());
        hash.update(modified.as_nanos().to_le_bytes());
        {
            use std::os::unix::fs::MetadataExt;
            hash.update(meta.dev().to_le_bytes());
            hash.update(meta.ino().to_le_bytes());
            hash.update(meta.ctime().to_le_bytes());
            hash.update(meta.ctime_nsec().to_le_bytes());
        }
        let sidecar = self.dir.join(format!("{name}.sha256"));
        let sha256 = match sidecar.symlink_metadata() {
            Ok(info) if eligible(&info) && info.len() == 65 => {
                let bytes = fs::read(sidecar)?;
                let Some(digest) = bytes.strip_suffix(b"\n") else {
                    return Ok(None);
                };
                if digest.len() != 64
                    || !digest
                        .iter()
                        .all(|&b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
                {
                    return Ok(None);
                }
                hash.update(digest);
                std::str::from_utf8(digest)?.to_owned()
            }
            Ok(_) => return Ok(None),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(None);
            }
            Err(e) => return Err(e.into()),
        };
        Ok(Some(Archive {
            name: name.to_owned(),
            size: meta.len(),
            modified: modified.as_secs(),
            revision: hex::encode(hash.finalize()),
            sha256,
        }))
    }
}

pub(crate) fn list(pkg: &AppPackage, dir: &Path, install_id: i64) -> Result<Vec<Archive>> {
    if !dir.try_exists()? {
        return Ok(Vec::new());
    }
    let Some(selector) = Selector::new(pkg, dir, install_id)? else {
        return Ok(Vec::new());
    };
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)? {
        let Ok(name) = entry?.file_name().into_string() else {
            continue;
        };
        if let Some(item) = selector.inspect(&name)? {
            entries.push(item);
        }
    }
    entries.sort_unstable_by(|a, b| {
        b.modified
            .cmp(&a.modified)
            .then_with(|| b.name.cmp(&a.name))
    });
    Ok(entries)
}

/// A newly published safety copy must be selectable for restore and carry a checksum.
pub(crate) fn published_identity(
    pkg: &AppPackage,
    dir: &Path,
    install_id: i64,
    name: &str,
) -> Result<(String, String)> {
    let archive = Selector::new(pkg, dir, install_id)?
        .context("no archive selector for this instance")?
        .inspect(name)?
        .context("safety backup unavailable for restore")?;
    Ok((archive.revision, archive.sha256))
}

pub(crate) fn verify(
    pkg: &AppPackage,
    dir: &Path,
    install_id: i64,
    name: &str,
    revision: &str,
) -> Result<()> {
    Selector::new(pkg, dir, install_id)?
        .context("no archive selector for this instance")?
        .verify(name, revision)
}

/// Stream the same descriptor whose revision was checked. Never reopen a
/// pathname supplied by the client after the final verification.
pub(crate) fn open_download(
    pkg: &AppPackage,
    dir: &Path,
    install_id: i64,
    name: &str,
    revision: &str,
) -> Result<(fs::File, String, String)> {
    let selector =
        Selector::new(pkg, dir, install_id)?.context("no archive selector for this instance")?;
    selector.verify(name, revision)?;
    let mut options = fs::OpenOptions::new();
    options.read(true);
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(dir.join(name))?;
    let meta = file.metadata()?;
    ensure!(eligible(&meta), "invalid backup file");
    let archive = selector
        .describe(name, &meta)?
        .filter(|a| a.revision == revision)
        .context("backup changed during download preparation")?;
    Ok((file, crate::ops::file_revision(&meta)?, archive.sha256))
}
