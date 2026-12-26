//! Full-object backup & restore engine: creates SHA-256 verified backups for panel
//! databases, websites, SQL databases (constant-memory streaming `.sql.gz`), and installed
//! apps, with optional remote upload to S3 / OSS / COS / R2 / WebDAV / SFTP and verified
//! one-click restore with pre-restore rollback protection.

pub(crate) mod database;
pub(crate) mod recovery;
pub(crate) mod retention;
use crate::jobs::snapshots as jobs;
use crate::state::AppState;
use crate::storage::{self, StorageTarget};
use anyhow::{Context, Result, bail, ensure};
use database::Profile;
use flate2::Compression;
use flate2::read::MultiGzDecoder;
use flate2::write::GzEncoder;
use jiff::Timestamp;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::fs::{self, File};
use std::io::{self, Read, Write};
#[cfg(target_os = "linux")]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub fn load_storage_target(state: &AppState, id: i64) -> Result<Option<StorageTarget>> {
    state.db.with_conn(|c| {
        c.query_row(
            "SELECT id, name, kind, endpoint, bucket, region, prefix, username, secret, extra_json
             FROM backup_targets WHERE id = ?1",
            [id],
            |r| {
                let extra_raw: String = r.get(9)?;
                Ok(StorageTarget {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    kind: r.get(2)?,
                    endpoint: r.get(3)?,
                    bucket: r.get(4)?,
                    region: r.get(5)?,
                    prefix: r.get(6)?,
                    username: r.get(7)?,
                    secret: r.get(8)?,
                    extra: serde_json::from_str(&extra_raw).unwrap_or_else(|_| json!({})),
                })
            },
        )
        .optional()
        .map_err(Into::into)
    })
}

fn archive_directory(src_dir: &Path, dst_tar_gz: &Path, task: Option<i64>) -> Result<()> {
    let parent = src_dir.parent().context("source dir has no parent")?;
    let name = src_dir
        .file_name()
        .context("invalid source dir name")?
        .to_string_lossy()
        .into_owned();
    let mut cmd = Command::new("tar");
    #[cfg(target_os = "linux")]
    cmd.process_group(0);
    let mut child = cmd
        .arg("-czf")
        .arg(dst_tar_gz)
        .arg("-C")
        .arg(parent)
        .arg("--")
        .arg(&name)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .context("failed to execute tar")?;
    let errors = drain_errors(child.stderr.take().context("missing archive stderr")?);
    let result = crate::task_recovery::wait_export(&mut child, task);
    let detail = errors.join().unwrap_or_default();
    if !result.as_ref().is_ok_and(|exit| exit.success()) {
        let _ = fs::remove_file(dst_tar_gz);
        result?;
        bail!("backup tar failed: {detail}");
    }
    Ok(())
}

fn source_dir(state: &AppState, scope: &str, name: &str) -> Result<PathBuf> {
    let (base, path) = if scope == "website" {
        let domain = crate::sites::nginx::normalize_domain(name)?;
        let spec = state.db.with_conn(|c| {
            Ok(c.query_row(
                "SELECT spec_json FROM websites WHERE primary_domain=?1",
                [&domain],
                |r| r.get::<_, String>(0),
            )
            .optional()?)
        })?;
        let spec: Value = serde_json::from_str(spec.as_deref().unwrap_or("{}"))?;
        let base = state.layout.sites_dir.clone();
        let path = crate::sites::nginx::resolve_docroot(spec["root"].as_str(), &base.join(domain))?;
        (base, path)
    } else {
        ensure!(
            scope == "app"
                && !name.starts_with('.')
                && !name.is_empty()
                && name.len() <= 128
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
            "invalid instance name"
        );
        let instance = state.db.with_conn(|c| {
            Ok(c.query_row(
                "SELECT package,deployment,version FROM app_installs WHERE name=?1",
                [name],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?)
        })?;
        let server = state.layout.server_dir.clone();
        let containers = state.layout.docker_dir.join("apps");
        match instance {
            Some((_, ref dep, _)) if dep == "container" => {
                (containers.clone(), containers.join(name))
            }
            Some((pkg, dep, version)) => {
                ensure!(
                    dep != "system",
                    "system service backups require an explicit managed directory"
                );
                ensure!(
                    !pkg.starts_with('.')
                        && pkg
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)),
                    "invalid package"
                );
                let mut path = server.join(&pkg);
                if pkg == "php" {
                    crate::sites::nginx::php_socket(
                        &state.layout.root,
                        &format!("managed:{version}"),
                    )?;
                    path.push(version);
                }
                (server, path)
            }
            None => {
                let native = server.join(name);
                let docker = containers.join(name);
                ensure!(
                    native.is_dir() != docker.is_dir(),
                    "no unique installed application directory"
                );
                if native.is_dir() {
                    (server, native)
                } else {
                    (containers, docker)
                }
            }
        }
    };
    ensure!(
        path.starts_with(&base) && path != base && path.file_name().is_some(),
        "object outside managed directory"
    );
    for dir in path
        .ancestors()
        .take_while(|d| *d != state.layout.root.as_path())
    {
        ensure!(!dir.is_symlink(), "backup directory cannot be a symlink");
    }
    Ok(path)
}

fn restore_directory(archive: &Path, target: &Path) -> Result<()> {
    let parent = target.parent().context("invalid restore root")?;
    let name = target.file_name().context("missing archive root")?;
    let stage = parent.join(format!(".armilore-restore-{}", uuid::Uuid::new_v4()));
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&stage)?;
    let old = stage.join(".previous");
    let result = (|| -> Result<()> {
        let out = Command::new("tar")
            .arg("-xzf")
            .arg(archive)
            .arg("-C")
            .arg(&stage)
            .arg("--")
            .arg(name)
            .output()
            .context("cannot unpack backup")?;
        ensure!(
            out.status.success(),
            "could not extract expected root: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let restored = stage.join(name);
        ensure!(
            restored != old
                && restored.symlink_metadata()?.is_dir()
                && fs::read_dir(&stage)?.count() == 1,
            "archive must contain exactly one directory"
        );
        let exists = target.try_exists()?;
        if exists {
            ensure!(
                target.symlink_metadata()?.is_dir(),
                "invalid restore destination"
            );
            fs::rename(target, &old)?;
        }
        if let Err(e) = fs::rename(&restored, target) {
            if exists && let Err(rollback) = fs::rename(&old, target) {
                bail!(
                    "restore failed: {e}; recover {} manually: {rollback}",
                    old.display()
                );
            }
            return Err(e.into());
        }
        Ok(())
    })();
    if (result.is_ok() || !old.exists())
        && let Err(e) = fs::remove_dir_all(&stage)
    {
        tracing::warn!("restore cleanup {}: {e}", stage.display());
    }
    result
}

// Always drain the error pipe, retaining only a bounded diagnostic tail.
fn drain_errors(mut stream: std::process::ChildStderr) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut buf = [0; 4096];
        let mut tail = Vec::new();
        while let Ok(n) = stream.read(&mut buf) {
            if n == 0 {
                break;
            }
            tail.extend_from_slice(&buf[..n]);
            if tail.len() > 8192 {
                tail.drain(..tail.len() - 8192);
            }
        }
        String::from_utf8_lossy(&tail).trim().to_owned()
    })
}

/// Streams a database dump binary's stdout directly through gzip into `dst_gz` with
/// constant ~64 KiB memory overhead regardless of database size.
fn stream_sql_dump_gzip(
    bin: &str,
    args: &[String],
    env_key: &str,
    env_val: &str,
    dst_gz: &Path,
    task: Option<i64>,
) -> Result<()> {
    let tmp = dst_gz.with_extension("gz.tmp");
    let mut cmd = Command::new(bin);
    #[cfg(target_os = "linux")]
    cmd.process_group(0);
    let mut child = cmd
        .args(args)
        .env(env_key, env_val)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("{bin} CLI not installed on host"))?;

    let mut stdout = child.stdout.take().context("missing dump stdout")?;
    let err_handle = drain_errors(child.stderr.take().context("missing dump stderr")?);

    let tmp_copy = tmp.clone();
    let (status, copy_res) = std::thread::scope(|scope| {
        let worker = scope.spawn(move || -> Result<()> {
            let tmp = &tmp_copy;

            let mut options = fs::OpenOptions::new();
            options.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let file = options.open(tmp)?;
            let mut gz = GzEncoder::new(file, Compression::default());
            ensure!(
                io::copy(&mut stdout, &mut gz)? > 0,
                "{bin} produced no backup"
            );
            let mut inner = gz.finish()?;
            inner.flush()?;
            inner.sync_all()?;
            Ok(())
        });
        let outcome = crate::task_recovery::wait_export(&mut child, task);
        let copied = worker
            .join()
            .unwrap_or_else(|_| Err(anyhow::anyhow!("SQL compression interrupted")));
        (outcome, copied)
    });
    let detail = err_handle.join().unwrap_or_default();
    if !status.as_ref().is_ok_and(|s| s.success()) || copy_res.is_err() {
        let _ = fs::remove_file(&tmp);
        let exit = status?;
        copy_res?;
        bail!("{bin} failed ({exit}): {detail}");
    }
    fs::rename(&tmp, dst_gz)?;
    Ok(())
}

fn validate_dump(path: &Path) -> Result<()> {
    let src = File::open(path)?;
    ensure!(src.metadata()?.len() > 0, "empty SQL backup");
    if path.extension().is_some_and(|e| e == "gz") {
        let mut data = flate2::read::MultiGzDecoder::new(src);
        ensure!(
            io::copy(&mut data, &mut io::sink())? > 0,
            "empty SQL backup"
        );
    }
    Ok(())
}

/// Streams a `.sql.gz` or `.sql` backup file directly into `mysql` / `psql` stdin.
fn stream_sql_restore(
    bin: &str,
    args: &[String],
    env_key: &str,
    env_val: &str,
    src_file: &Path,
) -> Result<()> {
    let src = File::open(src_file)?;
    let mut child = Command::new(bin)
        .args(args)
        .env(env_key, env_val)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("{bin} CLI not installed on host"))?;

    let mut stdin = child.stdin.take().context("missing restore stdin")?;
    let errors = drain_errors(child.stderr.take().context("missing restore stderr")?);
    let is_gz = src_file
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.ends_with(".gz"));

    let feed_res = if is_gz {
        let mut dec = MultiGzDecoder::new(src);
        io::copy(&mut dec, &mut stdin)
    } else {
        let mut reader = src;
        io::copy(&mut reader, &mut stdin)
    };
    drop(stdin);
    if feed_res.is_err() {
        let _ = child.kill();
    }
    let status = child.wait()?;
    let detail = errors.join().unwrap_or_default();
    ensure!(status.success(), "{bin} restore failed: {detail}");
    feed_res?;
    Ok(())
}

fn safe_slug(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .take(64)
        .collect();
    let cleaned = cleaned.replace('.', "_");
    if cleaned.is_empty() {
        "target".into()
    } else {
        cleaned
    }
}

/// Creates a verified local backup artifact for `scope` (`panel` | `website` | `database` | `app`)
/// and optionally uploads it to `storage_id` (S3/OSS/COS/R2/WebDAV/SFTP), logging in `backup_records`.
pub async fn run_backup(
    state: &AppState,
    scope: &str,
    target_name: &str,
    storage_id: i64,
) -> Result<Value> {
    run_selected_backup(state, scope, target_name, storage_id, "").await
}

pub async fn run_selected_backup(
    state: &AppState,
    scope: &str,
    target_name: &str,
    storage_id: i64,
    database: &str,
) -> Result<Value> {
    run_scheduled_backup(state, scope, target_name, storage_id, database, None).await
}

pub(crate) async fn run_scheduled_backup(
    state: &AppState,
    scope: &str,
    target_name: &str,
    storage_id: i64,
    database: &str,
    task: Option<i64>,
) -> Result<Value> {
    ensure!(
        scope == "database" || database.is_empty(),
        "database name on non-SQL backup"
    );
    let ts = format!(
        "{}-{}",
        Timestamp::now().strftime("%Y%m%d-%H%M%S"),
        uuid::Uuid::new_v4().simple()
    );
    ensure!(storage_id >= 0, "invalid storage id");
    let remote = if storage_id > 0 {
        Some(load_storage_target(state, storage_id)?.context("storage target not found")?)
    } else {
        None
    };
    let mut source_ref = String::new();
    let out_dir = state.layout.backup_dir.join("objects");
    fs::create_dir_all(&out_dir)?;
    ensure!(
        out_dir.symlink_metadata()?.is_dir(),
        "invalid backup directory"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&out_dir, fs::Permissions::from_mode(0o700))?;
    }

    let (local_path, filename, label): (PathBuf, String, String) = match scope {
        "panel" => {
            let snap = jobs::backup(state.clone(), 0, 0).await?;
            let path = state.layout.backup_dir.join(&snap);
            (path, snap, "panel".into())
        }
        "website" | "app" => {
            let src = source_dir(state, scope, target_name)?;
            ensure!(src.is_dir(), "missing source directory {}", src.display());
            source_ref = src.to_string_lossy().into_owned();
            let fname = format!("{scope}-{}-{ts}.tar.gz", safe_slug(target_name));
            let dst = out_dir.join(&fname);
            let dst_c = dst.clone();
            tokio::task::spawn_blocking(move || archive_directory(&src, &dst_c, task)).await??;
            (dst, fname, target_name.to_string())
        }
        "database" => {
            let db = Profile::load(state, target_name, database)?;
            source_ref = db.identity();
            let slug = safe_slug(target_name);
            let suffix = if database.is_empty() {
                String::new()
            } else {
                format!("-{}", safe_slug(database))
            };
            let filename = format!("db-{}-{slug}{suffix}-{ts}.sql.gz", db.engine());
            let dst = out_dir.join(&filename);
            let output = dst.clone();
            tokio::task::spawn_blocking(move || db.dump(&output, task)).await??;
            (dst, filename, target_name.trim().to_owned())
        }
        other => bail!("unsupported backup scope: {other}"),
    };

    let size = fs::symlink_metadata(&local_path)?.len() as i64;
    let file = local_path.clone();
    let sha = tokio::task::spawn_blocking(move || jobs::digest(&file)).await??;

    let now = Timestamp::now().as_second();
    let initial = if remote.is_some() {
        "uploading"
    } else {
        "success"
    };
    let id=state.db.with_conn(|c|{
        c.execute(
            "INSERT INTO backup_records(scope,target_name,storage_id,filename,remote_path,size,sha256,status,error,created_at,source_ref,database_name)
             VALUES(?1,?2,?3,?4,'',?5,?6,?7,'',?8,?9,?10)",
            params![scope,label,storage_id,filename,size,sha,initial,now,source_ref,database],
        )?;
        Ok(c.last_insert_rowid())
    })?;
    let mut remote_path = String::new();
    let mut status = "success".to_string();
    let mut err_msg = String::new();
    if let Some(target) = remote {
        match storage::upload_backup(
            state.layout.cert_dir(),
            &target,
            &local_path,
            &filename,
            &sha,
        )
        .await
        {
            Ok(rp) => remote_path = rp,
            Err(e) => {
                status = "partial".into();
                err_msg = format!("local ok; remote upload failed: {e}");
            }
        }
    }

    if storage_id > 0 {
        state.db.with_conn(|c|{
            ensure!(c.execute(
                "UPDATE backup_records SET remote_path=?1,status=?2,error=?3 WHERE id=?4 AND status='uploading'",
                params![remote_path,status,err_msg,id])?==1,"could not finalize backup record");
            Ok(())
        })?;
    }

    Ok(json!({
        "id": id,
        "scope": scope,
        "target_name": label,
        "database_name":database,
        "filename": filename,
        "remote_path": remote_path,
        "size": size,
        "sha256": sha,
        "status": status,
        "error": err_msg,
        "created_at": now
    }))
}

/// Resolves the local file path of a `backup_records` entry for download or restore.
pub fn resolve_record_file(state: &AppState, scope: &str, filename: &str) -> Result<PathBuf> {
    let path = record_path(state, scope, filename)?;
    ensure!(
        path.symlink_metadata()?.is_file(),
        "local backup file not found: {filename}"
    );
    Ok(path)
}
pub(crate) fn record_path(state: &AppState, scope: &str, filename: &str) -> Result<PathBuf> {
    ensure!(
        !filename.is_empty()
            && filename.len() <= 255
            && !filename.starts_with('.')
            && filename
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            && (scope != "panel" || jobs::valid_name(filename))
            && !filename.contains('/')
            && !filename.contains('\\')
            && !filename.contains(".."),
        "invalid backup filename"
    );
    let path = if scope == "panel" {
        state.layout.backup_dir.join(filename)
    } else {
        state.layout.backup_dir.join("objects").join(filename)
    };
    ensure!(
        !path.parent().is_some_and(|dir| dir.is_symlink()),
        "invalid backup folder"
    );
    Ok(path)
}

/// Restores a verified `website`, `app`, or `database` object backup after strict SHA-256
/// checksum validation and archive traversal checking.
pub async fn restore_backup(state: &AppState, record_id: i64) -> Result<Value> {
    let rec: Option<(String,String,String,String,String,String)> = state.db.with_conn(|c| {
        c.query_row(
            "SELECT scope, target_name, filename, sha256,source_ref,database_name FROM backup_records WHERE id = ?1",
            [record_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?,r.get(4)?,r.get(5)?)),
        ).optional().map_err(Into::into)
    })?;
    let Some((scope, target_name, filename, expected_sha, source_ref, database)) = rec else {
        bail!("backup record #{record_id} not found");
    };
    if scope == "panel" {
        bail!("Panel SQLite snapshots must be restored offline using `armilore restore --confirm`");
    }
    if !record_path(state, &scope, &filename)?.try_exists()? {
        recovery::retrieve(state, record_id).await?;
    }
    let local_path = resolve_record_file(state, &scope, &filename)?;
    let file = local_path.clone();
    let actual_sha = tokio::task::spawn_blocking(move || jobs::digest(&file)).await??;
    ensure!(
        actual_sha == expected_sha,
        "SHA-256 mismatch: backup artifact may be corrupted"
    );

    let _site = if scope == "website" {
        Some(crate::sites::apply::lock().await)
    } else {
        None
    };
    let _docker = if scope == "app" {
        Some(crate::ops::lock_resource("docker").await)
    } else {
        None
    };
    let mut safety = None;
    let mut started = false;
    let result: Result<()> = async {
        match scope.as_str() {
            "website" | "app" => {
                let target = source_dir(state, &scope, &target_name)?;
                ensure!(
                    if source_ref.is_empty() {
                        target.file_name().and_then(|n| n.to_str()) == Some(target_name.as_str())
                    } else {
                        target == Path::new(&source_ref)
                    },
                    "restore target directory has changed"
                );
                if target.is_dir() {
                    safety = Some(run_backup(state, &scope, &target_name, 0).await?);
                }
                let safety_id = safety.as_ref().and_then(|s| s["id"].as_i64()).unwrap_or(0);
                recovery::begin(state, record_id, safety_id)?;
                started = true;
                tokio::task::spawn_blocking(move || restore_directory(&local_path, &target))
                    .await??;
            }
            "database" => {
                let db = Profile::load(state, &target_name, &database)?;
                ensure!(
                    !source_ref.is_empty() && db.identity() == source_ref,
                    "cannot verify original database profile"
                );
                let verify = local_path.clone();
                tokio::task::spawn_blocking(move || validate_dump(&verify)).await??;
                let copy = run_selected_backup(state, &scope, &target_name, 0, &database).await?;
                let safety_id = copy["id"].as_i64().context("missing safety backup ID")?;
                let path = resolve_record_file(
                    state,
                    "database",
                    copy["filename"]
                        .as_str()
                        .context("missing safety backup path")?,
                )?;
                let expected = copy["sha256"]
                    .as_str()
                    .context("missing safety digest")?
                    .to_owned();
                tokio::task::spawn_blocking(move || -> Result<()> {
                    ensure!(
                        jobs::digest(&path)? == expected,
                        "safety backup checksum mismatch"
                    );
                    validate_dump(&path)
                })
                .await??;
                safety = Some(copy);
                recovery::begin(state, record_id, safety_id)?;
                started = true;
                tokio::task::spawn_blocking(move || db.restore(&local_path)).await??;
            }
            other => bail!("unsupported restore scope: {other}"),
        }
        Ok(())
    }
    .await;
    if started {
        let error = result.as_ref().err().map(|e| e.to_string());
        recovery::finish(state, record_id, error.as_deref())?;
    }
    result?;
    Ok(json!({
        "restored": true,
        "safety_record": safety.as_ref().map(|s|&s["id"]),
        "id": record_id,
        "scope": scope,
        "target_name": target_name
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::CatalogService;
    use crate::config::{Layout, PanelConfig};
    use crate::db::Database;
    use crate::telemetry::TelemetryService;
    use std::sync::{Arc, RwLock};

    #[tokio::test]
    async fn website_backup_and_verified_restore_roundtrip() {
        let root =
            std::env::temp_dir().join(format!("armilore-bktest-{}", uuid::Uuid::new_v4().simple()));
        let layout = Layout::new(&root);
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        let state = AppState {
            layout: layout.clone(),
            config: Arc::new(RwLock::new(PanelConfig::default())),
            db: db.clone(),
            telemetry: TelemetryService::new(db.clone()).expect("telemetry initialization"),
            catalog: CatalogService::new(root.join("apps"), root.clone(), db),
            dev_mode: true,
            tls_active: false,
            full_host_access: false,
        };

        let site_dir = layout.sites_dir.join("demo.example.com");
        fs::create_dir_all(&site_dir).unwrap();
        fs::write(site_dir.join("index.html"), "<h1>original-v1</h1>").unwrap();

        let rec = run_backup(&state, "website", "demo.example.com", 0)
            .await
            .unwrap();
        let rec_id = rec["id"].as_i64().unwrap();
        assert_eq!(rec["status"], "success");

        // Mutate live site content, then restore from verified archive
        fs::write(site_dir.join("index.html"), "<h1>corrupted</h1>").unwrap();
        let restored = restore_backup(&state, rec_id).await.unwrap();
        assert_eq!(restored["restored"], true);
        assert_eq!(
            fs::read_to_string(site_dir.join("index.html")).unwrap(),
            "<h1>original-v1</h1>"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn scheduled_retention_prunes_only_excess_unprotected_scheduled_copies() {
        let root =
            std::env::temp_dir().join(format!("armilore-bkret-{}", uuid::Uuid::new_v4().simple()));
        let layout = Layout::new(&root);
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        let state = AppState {
            layout: layout.clone(),
            config: Arc::new(RwLock::new(PanelConfig::default())),
            db: db.clone(),
            telemetry: TelemetryService::new(db.clone()).expect("telemetry initialization"),
            catalog: CatalogService::new(root.join("apps"), root.clone(), db.clone()),
            dev_mode: true,
            tls_active: false,
            full_host_access: false,
        };

        let site_dir = layout.sites_dir.join("ret.example.com");
        fs::create_dir_all(&site_dir).unwrap();
        fs::write(site_dir.join("index.html"), "hello").unwrap();

        db.with_conn(|c| {
            c.execute(
                "INSERT INTO schedules (id, name, expression, action, target, enabled, retain, backup_scope, database_name, storage_id, active_from, created_at)
                 VALUES (7, 'nightly-site', '0 3 * * *', 'object_backup', 'ret.example.com', 1, 2, 'website', '', 0, 0, 100)",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        // Create 1 manual copy + 3 scheduled copies (retain = 2 -> oldest scheduled copy must be pruned, manual must stay).
        let manual = run_backup(&state, "website", "ret.example.com", 0)
            .await
            .unwrap();
        let manual_id = manual["id"].as_i64().unwrap();

        let s1 = run_scheduled_backup(&state, "website", "ret.example.com", 0, "", None)
            .await
            .unwrap();
        let s1_id = s1["id"].as_i64().unwrap();
        retention::after_success(&state, 7, s1_id, 2).await.unwrap();

        let s2 = run_scheduled_backup(&state, "website", "ret.example.com", 0, "", None)
            .await
            .unwrap();
        let s2_id = s2["id"].as_i64().unwrap();
        retention::after_success(&state, 7, s2_id, 2).await.unwrap();

        let s3 = run_scheduled_backup(&state, "website", "ret.example.com", 0, "", None)
            .await
            .unwrap();
        let s3_id = s3["id"].as_i64().unwrap();
        let pruned = retention::after_success(&state, 7, s3_id, 2).await.unwrap();
        assert_eq!(pruned, 1);

        let remaining_ids: Vec<i64> = db
            .with_conn(|c| {
                let mut stmt = c.prepare("SELECT id FROM backup_records ORDER BY id")?;
                let rows = stmt.query_map([], |r| r.get(0))?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .unwrap();
        assert_eq!(remaining_ids, vec![manual_id, s2_id, s3_id]);
        assert!(
            !layout
                .backup_dir
                .join("objects")
                .join(s1["filename"].as_str().unwrap())
                .exists()
        );

        let _ = fs::remove_dir_all(&root);
    }
}
