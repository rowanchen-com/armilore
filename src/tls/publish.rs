//! Publish a certificate pair only into administrator-owned directories.
//! Never interpolate a hook into shell text or inherit panel credentials.
use crate::{ops, state::AppState};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{OptionalExtension, params};
use std::fs::{File, OpenOptions, Permissions};
use std::io::Write;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use tokio::{io::AsyncReadExt, process::Command};

fn directory(state: &AppState, text: &str) -> Result<File> {
    let path = Path::new(text);
    ensure!(
        path.is_absolute()
            && path.components().count() >= 3
            && text.len() <= 1024
            && !text.chars().any(char::is_control)
            && !text
                .split('/')
                .skip(1)
                .any(|s| matches!(s, "" | "." | "..")),
        "invalid push directory"
    );
    let mut deny: Vec<PathBuf> = [
        "/etc",
        "/proc",
        "/sys",
        "/dev",
        "/boot",
        "/usr",
        "/bin",
        "/sbin",
        "/lib",
        "/lib64",
        "/run",
        "/tmp",
        "/var/tmp",
        "/root",
        "/var/run",
        "/var/spool",
        "/var/lib/docker",
    ]
    .iter()
    .map(PathBuf::from)
    .collect();
    let layout = &state.layout;
    deny.extend([
        layout.root.join("panel"),
        layout.sites_dir.clone(),
        layout.backup_dir.clone(),
        layout.docker_dir.clone(),
    ]);
    ensure!(
        !deny.iter().any(|d| path.starts_with(d)),
        "protected directory"
    );
    ops::mounts::verify(path, true, &deny)?;
    let mut options = OpenOptions::new();
    options
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY);
    let mut dir = options.open("/")?;
    for part in path.components().skip(1) {
        let Component::Normal(name) = part else {
            bail!("invalid path")
        };
        dir = options.open(crate::sites::defaults::pinned(&dir).join(name))?;
        let meta = dir.metadata()?;
        ensure!(
            meta.uid() == 0 && meta.mode() & 0o022 == 0,
            "directory must be root-owned without group or public write access"
        );
    }
    Ok(dir)
}

fn command(text: &str) -> Result<Command> {
    let args: Vec<_> = text.split_ascii_whitespace().collect();
    let (binary, target) = match args.as_slice() {
        ["systemctl", "reload" | "try-reload-or-restart", name] if name.ends_with(".service") => {
            ("/usr/bin/systemctl", *name)
        }
        ["docker", "kill", "--signal=HUP", name] | ["docker", "restart", name] => {
            ("/usr/bin/docker", *name)
        }
        _ => bail!("invalid reload command"),
    };
    ensure!(
        text.len() <= 256
            && !text.chars().any(char::is_control)
            && target
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            && target
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'@')),
        "invalid service or container name"
    );
    let mut cmd = Command::new(binary);
    cmd.env_clear()
        .env("PATH", "/usr/bin:/bin")
        .args(&args[1..])
        .stdin(Stdio::null())
        .kill_on_drop(true);
    Ok(cmd)
}

pub(crate) fn validate(state: &AppState, path: &str, hook: &str) -> Result<()> {
    if !path.is_empty() {
        directory(state, path)?;
    }
    if !hook.is_empty() {
        command(hook)?;
    }
    Ok(())
}

fn write(path: &Path, content: &[u8], mode: u32) -> Result<()> {
    let temp = path.with_file_name(format!(".push-{}", uuid::Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&temp)?;
    let result = (|| -> Result<()> {
        file.write_all(content)?;
        file.set_permissions(Permissions::from_mode(mode))?;
        file.sync_all()?;
        std::fs::rename(&temp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(temp);
    }
    result
}

fn publish(state: &AppState, text: &str, cert: &str, key: &str) -> Result<()> {
    let dir = directory(state, text)?;
    let base = crate::sites::defaults::pinned(&dir);
    let chain = base.join("fullchain.pem");
    let private = base.join("privkey.pem");
    for path in [&chain, &private] {
        match path.symlink_metadata() {
            Ok(meta) => ensure!(
                meta.is_file()
                    && meta.nlink() == 1
                    && meta.uid() == 0
                    && meta.len() <= 262144
                    && meta.mode() & 0o022 == 0,
                "unsafe existing certificate file"
            ),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    // The certificate is renamed last. If that rename fails only the key
    // needs to be restored, always with private permissions.
    let previous = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&private)
    {
        Ok(file) => {
            use std::io::Read;
            let mut data = Vec::new();
            file.take(262145).read_to_end(&mut data)?;
            ensure!(data.len() <= 262144, "private key too large");
            Some(data)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    write(&private, key.as_bytes(), 0o600)?;
    if let Err(e) = write(&chain, cert.as_bytes(), 0o644) {
        match previous {
            Some(data) => write(&private, &data, 0o600),
            None => std::fs::remove_file(&private).map_err(anyhow::Error::from),
        }
        .context("certificate rollback failed")?;
        dir.sync_all()?;
        return Err(e);
    }
    dir.sync_all()?;
    Ok(())
}

async fn hook(text: &str) -> Result<String> {
    let mut cmd = command(text)?;
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let out = child.stdout.take().context("missing stdout")?;
    let err = child.stderr.take().context("missing stderr")?;
    async fn read(input: impl tokio::io::AsyncRead + Unpin) -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        input.take(4097).read_to_end(&mut bytes).await?;
        ensure!(bytes.len() <= 4096, "hook output too large");
        Ok(bytes)
    }
    let (status, a, b) = tokio::time::timeout(std::time::Duration::from_secs(30), async {
        tokio::try_join!(
            async { Ok::<_, anyhow::Error>(child.wait().await?) },
            read(out),
            read(err)
        )
    })
    .await
    .context("reload timeout")??;
    let message = String::from_utf8_lossy(&[a, b].concat())
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .collect::<String>();
    ensure!(status.success(), "reload failed: {status} {message}");
    Ok(format!("{status} {message}"))
}

pub(crate) async fn run(state: &AppState, id: i64, task: i64) -> Result<()> {
    let _lease = ops::lock_resource("certificate-push").await;
    let row = state
        .db
        .with_conn(|c| Ok(c.query_row("SELECT push_dir,post_hook,cert_pem,key_pem FROM certificates WHERE id=?1 AND (push_dir<>'' OR post_hook<>'')", [id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?))).optional()?))?;
    let Some((dir, cmd, cert, key)) = row else {
        return Ok(());
    };
    state.db.try_log_operation(
        "certificate",
        "publish",
        &id.to_string(),
        "system",
        "",
        "running",
    )?;
    let result = async {
        if !dir.is_empty() {
            super::check_site_pair(&cert, &key, &[])?;
            publish(state, &dir, &cert, &key)?;
        }
        let output = if cmd.is_empty() {
            String::new()
        } else {
            hook(&cmd).await?
        };
        Ok::<_, anyhow::Error>(output)
    }
    .await;
    state.db.log_operation(
        "certificate",
        "publish",
        &id.to_string(),
        "system",
        "",
        if result.is_ok() { "success" } else { "failed" },
    );
    let text = match &result {
        Ok(output) => format!("[publish] OK {output}\n"),
        Err(error) => format!("[publish] {error}\n"),
    };
    state.db.with_conn(|c| {
        c.execute(
            "UPDATE tasks SET output=output||?2 WHERE id=?1 AND status='running'",
            params![task, text],
        )?;
        Ok(())
    })?;
    result
        .map(|_| ())
        .map_err(|_| anyhow::anyhow!("certificate publishing failed, see task log"))
}

pub(crate) fn enqueue(state: &AppState, id: i64) -> Result<Option<i64>> {
    let task = state.db.with_conn(|c| {
        Ok(c.query_row(
            "INSERT INTO tasks(action,target,status,created_at)
        SELECT 'certificate.publish',name,'running',unixepoch() FROM certificates WHERE id=?1 AND (push_dir<>'' OR post_hook<>'') RETURNING id",
            [id],
            |r| r.get::<_, i64>(0),
        )
        .optional()?)
    })?;
    if let Some(task) = task {
        let ctx = state.clone();
        tokio::spawn(async move {
            let result = run(&ctx, id, task).await;
            let status = if result.is_ok() { "success" } else { "failed" };
            let error = result.err().map(|e| e.to_string()).unwrap_or_default();
            if let Err(e) = ctx.db.with_conn(|c| {
                c.execute("UPDATE tasks SET status=?2,output=output||?3,finished_at=unixepoch() WHERE id=?1", params![task, status, error])?;
                Ok(())
            }) {
                tracing::error!("failed to finish certificate task #{task}: {e}");
            }
        });
    }
    Ok(task)
}
