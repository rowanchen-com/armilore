//! Uncompressed, bounded archives. Restore accepts only a panel-created
//! file for this exact server and namespace and verifies it before --drop.
use super::{Server, execute};
use crate::{
    auth::sha256_hex,
    ops,
    sites::defaults::{open_root, pinned},
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Child,
};

const LIMIT: u64 = 8 * 1024 * 1024 * 1024;
fn folder(state: &AppState) -> Result<File> {
    let dir = open_root(Path::new("/"), &state.layout.backup_dir)?;
    let m = dir.metadata()?;
    ensure!(m.uid() == 0 && m.mode() & 0o022 == 0, "unsafe backup root");
    Ok(dir)
}
fn prefix(s: &Server) -> Result<String> {
    let key = serde_json::to_vec(&(
        &s.name,
        &s.p.connection,
        s.p.created_at,
        s.local.as_ref().map(|cfg| cfg.install_id),
    ))?;
    Ok(format!("mongo-{}-", &sha256_hex(key)[..24]))
}

pub(super) fn list(state: &AppState, s: &Server) -> Result<Vec<Value>> {
    let dir = folder(state)?;
    let start = prefix(s)?;
    let mut list = Vec::new();
    for entry in std::fs::read_dir(pinned(&dir))? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().to_string();
        let Some((db, hash)) = name
            .strip_prefix(&start)
            .and_then(|v| v.strip_suffix(".archive"))
            .and_then(|v| v.rsplit_once('.'))
        else {
            continue;
        };
        if hash.len() != 64
            || !hash.bytes().all(|b| b.is_ascii_hexdigit())
            || !entry.file_type()?.is_file()
        {
            continue;
        }
        let meta = entry.metadata()?;
        list.push(json!({"database":db,"id":hash,"time":meta.mtime(),"bytes":meta.len()}));
        ensure!(list.len() <= 4096, "too many MongoDB archives");
    }
    list.sort_unstable_by_key(|item| std::cmp::Reverse(item["time"].as_i64()));
    Ok(list)
}

async fn process(s: &Server, db: &str, restore: bool) -> Result<Child> {
    let (mut cmd, host, port) =
        s.p.mongo_command(if restore { "mongorestore" } else { "mongodump" })
            .await?;
    ensure!(
        !host.starts_with('-') && !s.p.connection.username.starts_with('-'),
        "invalid host or user"
    );
    cmd.arg(format!("--host={host}"))
        .arg(format!("--port={port}"))
        .arg(format!("--username={}", s.p.connection.username))
        .args(["--authenticationDatabase=admin", "--archive", "--quiet"]);
    if restore {
        cmd.args(["--drop", "--stopOnError"])
            .arg(format!("--nsInclude={db}.*"))
            .stdout(Stdio::null());
    } else {
        cmd.arg(format!("--db={db}")).stdout(Stdio::piped());
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let config = format!("password: {}\n", serde_json::to_string(&s.p.password)?);
    child
        .stdin
        .as_mut()
        .context("missing archive input")?
        .write_all(config.as_bytes())
        .await?;
    Ok(child)
}

async fn hash(input: &mut tokio::fs::File) -> Result<String> {
    let mut buf = vec![0; 65536];
    let mut sha = Sha256::new();
    let mut total = 0;
    loop {
        let n = input.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        total += n as u64;
        ensure!(total <= LIMIT, "archive too large");
        sha.update(&buf[..n]);
    }
    ensure!(total > 0, "empty archive");
    Ok(hex::encode(sha.finalize()))
}

pub(super) async fn dump(state: &AppState, s: &Server, db: &str) -> Result<()> {
    let dir = folder(state)?;
    let base = pinned(&dir);
    let limit = ops::archive_space(&base, 0)?.payload_limit().min(LIMIT);
    ensure!(limit > 0, "insufficient free space");
    let tmp = base.join(format!(".mongo-{}", uuid::Uuid::new_v4()));
    let file = OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&tmp)?;
    let work = async {
        use tokio::io::AsyncSeekExt;
        let mut out = tokio::fs::File::from_std(file);
        let mut child = process(s, db, false).await?;
        drop(child.stdin.take());
        let mut stream = child
            .stdout
            .take()
            .context("missing archive")?
            .take(limit + 1);
        let n = tokio::io::copy(&mut stream, &mut out).await?;
        ensure!(
            n > 0 && n <= limit && child.wait().await?.success(),
            "mongodump failed or exceeded its space budget"
        );
        out.sync_all().await?;
        out.rewind().await?;
        let digest = hash(&mut out).await?;
        let path = base.join(format!("{}{db}.{digest}.archive", prefix(s)?));
        std::fs::rename(&tmp, path)?;
        dir.sync_all()?;
        Ok::<_, anyhow::Error>(())
    };
    let result = tokio::time::timeout(Duration::from_secs(1800), work).await;
    let _ = std::fs::remove_file(&tmp);
    result.context("mongodump timed out")?
}

pub(super) async fn restore(state: &AppState, s: &Server, db: &str, digest: &str) -> Result<()> {
    use tokio::io::AsyncSeekExt;
    ensure!(
        digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()),
        "invalid archive id"
    );
    let dir = folder(state)?;
    let path = pinned(&dir).join(format!("{}{db}.{digest}.archive", prefix(s)?));
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    ensure!(
        meta.is_file()
            && meta.uid() == 0
            && meta.nlink() == 1
            && meta.mode() & 0o077 == 0
            && meta.len() <= LIMIT,
        "unsafe database archive"
    );
    let mut input = tokio::fs::File::from_std(file);
    ensure!(
        hash(&mut input).await? == digest,
        "archive checksum mismatch"
    );
    input.rewind().await?;
    let dbs = execute(&s.p, json!({"action":"list"})).await?;
    if dbs
        .as_array()
        .context("invalid database list")?
        .iter()
        .any(|d| d["name"] == db)
    {
        dump(state, s, db).await.context("safety backup failed")?;
    }
    tokio::time::timeout(Duration::from_secs(1800), async {
        let mut child = process(s, db, true).await?;
        let mut pipe = child.stdin.take().context("missing archive input")?;
        let n = tokio::io::copy(&mut input.take(meta.len()), &mut pipe).await?;
        drop(pipe);
        ensure!(
            n == meta.len() && child.wait().await?.success(),
            "mongorestore failed"
        );
        Ok::<_, anyhow::Error>(())
    })
    .await
    .context("mongorestore timed out")?
}
