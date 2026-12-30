//! Node-local Docker archives. A private directory publishes the data and its
//! receipt together. HTTP and agent requests address receipts only by UUID.
use crate::{
    config::Layout,
    docker::{hex_id, storage, valid_name},
    ops,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};
use uuid::Uuid;

const DATA: &str = "data.tar";
const RECEIPT: &str = "snapshot.json";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Snapshot {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) bytes: u64,
    pub(super) volume_bytes: u64,
    pub(super) sha256: String,
    created: i64,
}

pub(super) fn valid_id(s: &str) -> bool {
    Uuid::parse_str(s).is_ok_and(|v| v.to_string() == s)
}

fn directory(layout: &Layout, create: bool) -> Result<PathBuf> {
    storage::backups(layout, &["volumes"], create)
}

fn open_file(path: &Path) -> Result<File> {
    ensure!(
        path.symlink_metadata()?.is_file(),
        "expected a regular backup file"
    );
    let mut opts = OpenOptions::new();
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = opts.read(true).open(path)?;
    ensure!(file.metadata()?.is_file(), "invalid volume backup file");
    Ok(file)
}

fn load(dir: &Path, id: &str) -> Result<Snapshot> {
    ensure!(valid_id(id), "invalid volume backup ID");
    let root = dir.join(id);
    ensure!(
        root.symlink_metadata()?.is_dir(),
        "invalid volume backup directory"
    );
    let receipt = open_file(&root.join(RECEIPT))?;
    ensure!(
        receipt.metadata()?.len() <= 4096,
        "invalid volume backup metadata"
    );
    let record: Snapshot = serde_json::from_reader(receipt)?;
    ensure!(
        record.id == id && valid_name(&record.name) && hex_id(&record.sha256) && record.bytes > 0,
        "invalid volume backup record"
    );
    Ok(record)
}

pub(in crate::docker) fn list(layout: &Layout) -> Result<Value> {
    let dir = directory(layout, false)?;
    let mut entries = Vec::new();
    let mut invalid = 0usize;
    if dir.try_exists()? {
        for entry in fs::read_dir(&dir)? {
            let id = entry?.file_name().to_string_lossy().into_owned();
            if !valid_id(&id) {
                continue;
            }
            match load(&dir, &id) {
                Ok(record) => entries.push(record),
                Err(_) => invalid += 1,
            }
        }
    }
    entries.sort_by_key(|item| std::cmp::Reverse(item.created));
    let mut records = Vec::with_capacity(entries.len());
    for entry in entries {
        let path = dir.join(&entry.id).join(DATA);
        let available = path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() == entry.bytes);
        let mut row = serde_json::to_value(entry)?;
        row["available"] = json!(available);
        records.push(row);
    }
    Ok(json!({"records":records,"invalid":invalid,"directory":dir}))
}

pub(super) struct Staging {
    dir: PathBuf,
    id: String,
}

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.dir.join(DATA));
        let _ = fs::remove_file(self.dir.join(RECEIPT));
        let _ = fs::remove_dir(&self.dir);
    }
}

fn sync_directory(path: &Path) -> Result<()> {
    File::open(path)?.sync_all()?;
    Ok(())
}

impl Staging {
    pub(super) fn create(layout: &Layout, bytes: u64) -> Result<(Self, File)> {
        let base = directory(layout, true)?;
        storage::reserve(&base.canonicalize()?, bytes)?;
        let id = Uuid::new_v4().to_string();
        let dir = base.join(format!(".pending-{id}"));
        let mut builder = fs::DirBuilder::new();
        let mut opts = OpenOptions::new();
        {
            use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
            builder.mode(0o700);
            opts.mode(0o600);
        }
        builder.create(&dir)?;
        let stage = Self { dir, id };
        let file = opts
            .read(true)
            .write(true)
            .create_new(true)
            .open(stage.dir.join(DATA))?;
        Ok((stage, file))
    }

    pub(super) fn finish(self, name: String, file: File, volume_bytes: u64) -> Result<String> {
        file.sync_all()?;
        let file_meta = file.metadata()?;
        let sha256 = verify(file)?.1;
        let record = Snapshot {
            id: self.id.clone(),
            name,
            bytes: file_meta.len(),
            volume_bytes,
            sha256,
            created: jiff::Timestamp::now().as_second(),
        };
        let base = self.dir.parent().context("missing volume backup parent")?;
        let final_dir = base.join(&record.id);
        ops::write_atomic(&self.dir.join(RECEIPT), &serde_json::to_vec(&record)?)?;
        sync_directory(&self.dir)?;
        ops::rename_exclusive(&self.dir, &final_dir)?;
        sync_directory(base)?;
        Ok(format!(
            "{} · {} B · SHA-256 {}",
            final_dir.join(DATA).display(),
            record.bytes,
            record.sha256
        ))
    }
}

pub(super) fn verify(mut file: File) -> Result<(File, String)> {
    let before = file.metadata()?;
    ensure!(
        before.len() >= 1536 && before.len().is_multiple_of(512),
        "incomplete Docker volume archive"
    );
    file.seek(SeekFrom::End(-1024))?;
    let mut end = [0; 1024];
    file.read_exact(&mut end)?;
    ensure!(end == [0; 1024], "missing end of Docker volume archive");
    file.rewind()?;
    let digest = crate::backups::snapshots::digest_reader(&mut file)?;
    ensure!(
        ops::metadata_unchanged(&before, &file.metadata()?)?,
        "volume backup changed while reading"
    );
    file.rewind()?;
    Ok((file, digest))
}

impl Snapshot {
    pub(super) fn confirmed(layout: &Layout, id: &str, expected: &str) -> Result<Self> {
        let snapshot = load(&directory(layout, false)?, id)?;
        ensure!(
            snapshot.sha256 == expected,
            "volume backup changed; refresh before continuing"
        );
        Ok(snapshot)
    }

    pub(super) async fn verified_file(&self, layout: &Layout) -> Result<File> {
        let file = open_file(&directory(layout, false)?.join(&self.id).join(DATA))?;
        ensure!(
            file.metadata()?.len() == self.bytes,
            "volume backup size mismatch"
        );
        let (file, digest) = tokio::task::spawn_blocking(move || verify(file)).await??;
        ensure!(digest == self.sha256, "volume backup checksum mismatch");
        Ok(file)
    }

    pub(super) fn delete(self, layout: &Layout) -> Result<String> {
        let base = directory(layout, false)?;
        let root = base.join(&self.id);
        let archive = root.join(DATA);
        if archive.try_exists()? {
            ensure!(
                archive.symlink_metadata()?.is_file(),
                "invalid volume backup"
            );
            fs::remove_file(archive)?;
        }
        fs::remove_file(root.join(RECEIPT))?;
        fs::remove_dir(root)?;
        sync_directory(&base)?;
        Ok(format!("{} / {}", self.name, self.id))
    }
}
