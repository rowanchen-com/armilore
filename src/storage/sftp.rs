//! SFTP backup target adapter using non-interactive OpenSSH SFTP batches with
//! strict host/port parsing, remote directory normalization, private-key materialization,
//! automatic remote directory creation, upload, connectivity test, and deletion.

use anyhow::{Context, Result, ensure};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

pub(super) struct SftpConfig<'a> {
    host: &'a str,
    port: u16,
    user: &'a str,
    remote_dir: &'a str,
    identity_file: Option<Identity>,
    password: Option<&'a str>,
}

pub(super) fn remote_dir(raw: &str) -> Result<String> {
    ensure!(
        raw.starts_with('/')
            && raw
                .chars()
                .all(|c| c.is_alphanumeric() || "/._-".contains(c))
            && !raw.split('/').any(|v| matches!(v, "." | "..")),
        "SFTP requires an absolute directory without dot segments or spaces"
    );
    let parts = raw.split('/').filter(|s| !s.is_empty()).collect::<Vec<_>>();
    Ok(format!("/{}", parts.join("/")))
}

pub(super) fn validate(target: &super::StorageTarget) -> Result<()> {
    let host = target.endpoint.as_str();
    let user = target.username.as_str();
    ensure!(
        !host.is_empty()
            && !host.starts_with('-')
            && host.len() <= 253
            && (!host.contains(':') || host.parse::<std::net::Ipv6Addr>().is_ok())
            && host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '-' | '_')),
        "enter the SFTP host or IP without a port"
    );
    ensure!(
        target.extra.port.is_some_and(|port| port > 0),
        "invalid SFTP port"
    );
    ensure!(
        !user.is_empty()
            && !user.starts_with('-')
            && user.len() <= 64
            && user
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')),
        "invalid SFTP username"
    );
    if target.extra.password_auth == Some(true) {
        ensure!(
            target.extra.identity_file.is_none()
                && target.secret.len() <= 1024
                && !target.secret.chars().any(char::is_control),
            "invalid SFTP credentials"
        );
    } else if let Some(path) = &target.extra.identity_file {
        ensure!(
            target.secret.is_empty(),
            "choose a private key file or paste a key, not both"
        );
        ensure!(
            Path::new(path).is_absolute() && Path::new(path).is_file(),
            "SFTP key must be an existing absolute file"
        );
    } else if !target.secret.is_empty() {
        ensure!(
            target.secret.starts_with("-----BEGIN ")
                && target.secret.ends_with("PRIVATE KEY-----")
                && target.secret.contains("\n-----END "),
            "SFTP requires a private key"
        );
    }
    Ok(())
}

impl<'a> SftpConfig<'a> {
    pub(super) fn remote_path(&self, key: &str) -> String {
        format!("{}/{key}", self.remote_dir.trim_end_matches('/'))
    }

    pub(super) fn open(target: &'a super::StorageTarget, cert_dir: &Path) -> Result<Self> {
        validate(target)?;
        ensure!(
            remote_dir(&target.prefix)? == target.prefix,
            "invalid SFTP destination"
        );
        let password = (target.extra.password_auth == Some(true)).then_some(target.secret.as_str());
        let identity_file = if password.is_none()
            && (target.extra.identity_file.is_some() || !target.secret.is_empty())
        {
            let material = if let Some(p) = &target.extra.identity_file {
                use std::os::unix::fs::MetadataExt;
                let f = super::open_source(Path::new(p))?;
                let meta = f.metadata()?;
                ensure!(
                    meta.uid() == 0 && meta.mode() & 0o077 == 0 && meta.len() <= 65536,
                    "expected a private SFTP key owned by root"
                );
                let mut key = String::new();
                std::io::Read::read_to_string(&mut std::io::Read::take(f, 65537), &mut key)?;
                ensure!(
                    key.len() <= 65536
                        && key.starts_with("-----BEGIN ")
                        && key.contains("PRIVATE KEY-----"),
                    "invalid SFTP key"
                );
                key
            } else {
                format!("{}\n", target.secret)
            };
            std::fs::create_dir_all(cert_dir)?;
            let path = cert_dir.join(format!(
                ".sftp-{}-{}.key",
                target.id,
                uuid::Uuid::new_v4().simple()
            ));
            crate::ops::write_atomic(&path, material.as_bytes())?;
            Some(Identity {
                path,
                temporary: true,
            })
        } else {
            None
        };
        Ok(Self {
            host: &target.endpoint,
            port: target.extra.port.context("missing SFTP port")?,
            user: &target.username,
            remote_dir: &target.prefix,
            identity_file,
            password,
        })
    }
}

/// Inline keys are private to one transfer and removed even when the command fails.
struct Identity {
    path: PathBuf,
    temporary: bool,
}
impl Drop for Identity {
    fn drop(&mut self) {
        if self.temporary
            && let Err(e) = std::fs::remove_file(&self.path)
        {
            tracing::warn!("could not remove temporary SFTP identity: {e}");
        }
    }
}

fn filename(name: &str) -> Result<()> {
    ensure!(
        !name.is_empty()
            && !name.starts_with(['.', '-'])
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
        "invalid remote filename"
    );
    Ok(())
}

async fn batch(cfg: &SftpConfig<'_>, commands: &str, seconds: u64) -> Result<()> {
    use std::os::fd::AsRawFd;
    use std::process::Stdio;
    let mut password_input = None;
    let mut cmd = if let Some(password) = cfg.password {
        ensure!(!password.is_empty(), "SFTP password required");
        let (reader, mut writer) = std::io::pipe()?;
        std::io::Write::write_all(&mut writer, format!("{password}\n").as_bytes())?;
        let fd = reader.as_raw_fd();
        let mut cmd = Command::new("sshpass");
        cmd.args([
            "-d",
            &fd.to_string(),
            "sftp",
            "-o",
            "BatchMode=no",
            "-o",
            "PreferredAuthentications=password",
            "-o",
            "NumberOfPasswordPrompts=1",
        ]);
        // SAFETY: only clear CLOEXEC on this child's dedicated, bounded password pipe.
        unsafe {
            cmd.pre_exec(move || {
                if libc::fcntl(fd, libc::F_SETFD, 0) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            })
        };
        password_input = Some(reader);
        cmd
    } else {
        let mut cmd = Command::new("sftp");
        cmd.args(["-o", "BatchMode=yes"]);
        cmd
    };
    cmd.args([
        "-q",
        "-b",
        "-",
        "-o",
        "StrictHostKeyChecking=accept-new",
        "-o",
        "ConnectTimeout=10",
        "-P",
        &cfg.port.to_string(),
    ]);
    if let Some(key) = &cfg.identity_file {
        cmd.args(["-o", "IdentitiesOnly=yes", "-i"]).arg(&key.path);
    }
    let host = if cfg.host.contains(':') {
        format!("[{}]", cfg.host)
    } else {
        cfg.host.to_owned()
    };
    cmd.arg(format!("{}@{host}", cfg.user))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd
        .spawn()
        .context("OpenSSH sftp or sshpass (password mode) not available")?;
    drop(password_input);
    let mut input = child.stdin.take().context("missing sftp batch input")?;
    tokio::time::timeout(Duration::from_secs(seconds), async move {
        let writer = async move {
            input.write_all(commands.as_bytes()).await?;
            input.shutdown().await
        };
        let (written, output) = tokio::join!(writer, child.wait_with_output());
        let output = output?;
        ensure!(
            output.status.success(),
            "SFTP operation failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
        written?;
        Ok::<_, anyhow::Error>(())
    })
    .await
    .context("SFTP operation timed out")?
}

fn directory_commands(dir: &str) -> String {
    let mut out = String::new();
    let mut path = String::new();
    for part in dir.split('/').filter(|p| !p.is_empty()) {
        path.push('/');
        path.push_str(part);
        out.push_str(&format!("-mkdir {path}\n"));
    }
    out.push_str(&format!("cd {dir}\n"));
    out
}

pub(super) async fn upload_file(
    cfg: &SftpConfig<'_>,
    local: &Path,
    remote_name: &str,
) -> Result<()> {
    filename(remote_name)?;
    let local = local.to_str().context("invalid local path")?;
    ensure!(
        !local.contains(['\n', '\r', '"', '\\', '*', '?', '[', ']']),
        "invalid local backup path"
    );
    let partial = format!(".armilore-{}.part", uuid::Uuid::new_v4().simple());
    let commands = format!(
        "{}put \"{local}\" {partial}\nrename {partial} {remote_name}\n",
        directory_commands(cfg.remote_dir)
    );
    batch(cfg, &commands, 3600).await
}

pub(super) async fn download(
    cfg: &SftpConfig<'_>,
    name: &str,
    dest: &Path,
    size: u64,
) -> Result<()> {
    filename(name)?;
    let local = dest.to_str().context("invalid local backup path")?;
    ensure!(
        !local.contains(['\n', '\r', '"', '\\', '*', '?', '[', ']']),
        "invalid local path"
    );
    let cmd = format!("cd {}\nget {name} \"{local}\"\n", cfg.remote_dir);
    let transfer = batch(cfg, &cmd, 3600);
    tokio::pin!(transfer);
    let mut tick = tokio::time::interval(Duration::from_millis(250));
    loop {
        tokio::select! {
            result=&mut transfer=>return result,
            _=tick.tick()=>{
                if let Ok(meta)=tokio::fs::symlink_metadata(dest).await{
                    ensure!(meta.is_file() && meta.len()<=size,"invalid remote file size");
                }
            }
        }
    }
}

pub(super) async fn delete_file(cfg: &SftpConfig<'_>, name: &str) -> Result<()> {
    filename(name)?;
    batch(cfg, &format!("cd {}\nrm {name}\n", cfg.remote_dir), 30).await
}

pub(super) async fn test_connection(cfg: &SftpConfig<'_>) -> Result<()> {
    let temp = format!(".armilore-{}", uuid::Uuid::new_v4().simple());
    let commands = format!(
        "{}mkdir {temp}\nrmdir {temp}\n",
        directory_commands(cfg.remote_dir)
    );
    batch(cfg, &commands, 30).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_absolute_remote_dirs() {
        assert_eq!(remote_dir("/srv//backups/").unwrap(), "/srv/backups");
        assert_eq!(remote_dir("/").unwrap(), "/");
        assert!(remote_dir("armilore").is_err());
        assert!(remote_dir("/srv/../keys").is_err());
    }

    #[test]
    fn records_the_same_path_as_the_sftp_transfer() {
        let mut cfg = SftpConfig {
            host: "localhost",
            port: 22,
            user: "backup",
            remote_dir: "/",
            identity_file: None,
            password: None,
        };
        assert_eq!(cfg.remote_path("site.tar"), "/site.tar");
        cfg.remote_dir = "/srv/backups";
        assert_eq!(cfg.remote_path("site.tar"), "/srv/backups/site.tar");
    }
}
