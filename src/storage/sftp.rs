//! SFTP backup target adapter using non-interactive OpenSSH SFTP batches with
//! strict host/port parsing, remote directory normalization, private-key materialization,
//! automatic remote directory creation, upload, connectivity test, and deletion.

use anyhow::{Context, Result, ensure};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

pub struct SftpConfig<'a> {
    pub host: &'a str,
    pub port: u16,
    pub user: &'a str,
    pub remote_dir: &'a str,
    pub identity_file: &'a str,
}

/// Parses `host:port`, `[ipv6]:port`, or bare `host` into `(host, port)`.
pub fn parse_host_port(endpoint: &str, fallback_port: u16) -> (String, u16) {
    let clean = endpoint
        .trim()
        .strip_prefix("sftp://")
        .or_else(|| endpoint.trim().strip_prefix("ssh://"))
        .unwrap_or(endpoint.trim())
        .trim_end_matches('/');
    if let Some(rest) = clean.strip_prefix('[')
        && let Some((host, tail)) = rest.split_once(']')
    {
        if host.parse::<std::net::Ipv6Addr>().is_err()
            || (!tail.is_empty()
                && !tail
                    .strip_prefix(':')
                    .is_some_and(|s| s.parse::<u16>().is_ok_and(|p| p > 0)))
        {
            return (String::new(), 0);
        }
        let port = tail
            .strip_prefix(':')
            .and_then(|p| p.parse::<u16>().ok())
            .filter(|&p| p > 0)
            .unwrap_or(fallback_port);
        return (host.to_string(), port);
    }
    if clean.matches(':').count() == 1
        && let Some((h, p_str)) = clean.rsplit_once(':')
        && let Ok(p) = p_str.parse::<u16>()
        && p > 0
    {
        return (h.trim().to_string(), p);
    }
    (clean.to_string(), fallback_port)
}

/// Ensures remote backup directories always start with `/` and reject traversal.
pub fn normalize_remote_dir(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "/var/backups/armilore".into()
    } else {
        format!("/{}", trimmed.trim_matches('/'))
    }
}

/// Inline keys are private to one transfer and removed even when the command fails.
pub struct Identity {
    path: PathBuf,
    temporary: bool,
}
impl std::ops::Deref for Identity {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.path
    }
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

pub fn resolve_identity_file(
    cert_dir: &Path,
    target_id: i64,
    explicit_path: &str,
    secret_pem: &str,
) -> Result<Option<Identity>> {
    let trimmed_path = explicit_path.trim();
    if !trimmed_path.is_empty() {
        let p = PathBuf::from(trimmed_path);
        ensure!(
            p.is_file(),
            "SFTP private key file not found: {trimmed_path}"
        );
        ensure!(p.is_absolute(), "SFTP key path must be absolute");
        return Ok(Some(Identity {
            path: p,
            temporary: false,
        }));
    }
    let pem = secret_pem.trim();
    if pem.contains("PRIVATE KEY-----") {
        std::fs::create_dir_all(cert_dir)?;
        let path = cert_dir.join(format!(
            ".sftp-{target_id}-{}.key",
            uuid::Uuid::new_v4().simple()
        ));
        crate::ops::write_atomic(&path, format!("{pem}\n").as_bytes())?;
        return Ok(Some(Identity {
            path,
            temporary: true,
        }));
    }
    ensure!(
        pem.is_empty(),
        "SFTP requires a private key, password login is not supported"
    );
    Ok(None)
}

fn validate(cfg: &SftpConfig<'_>) -> Result<()> {
    ensure!(
        !cfg.host.is_empty()
            && !cfg.host.starts_with('-')
            && (!cfg.host.contains(':') || cfg.host.parse::<std::net::Ipv6Addr>().is_ok())
            && cfg.host.len() <= 253
            && cfg
                .host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '-' | '_')),
        "invalid SFTP host"
    );
    ensure!(cfg.port >= 1, "invalid SFTP port");
    ensure!(
        !cfg.user.is_empty()
            && !cfg.user.starts_with('-')
            && cfg.user.len() <= 64
            && cfg
                .user
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')),
        "invalid SFTP username"
    );
    ensure!(
        cfg.remote_dir.starts_with('/')
            && cfg
                .remote_dir
                .chars()
                .all(|c| c.is_alphanumeric() || "/._-".contains(c))
            && !cfg.remote_dir.contains("..")
            && !cfg.remote_dir.chars().any(|c| {
                c.is_control() || c.is_whitespace() || matches!(c, '\'' | '"' | ';' | '$' | '`')
            }),
        "invalid SFTP remote directory"
    );
    if !cfg.identity_file.trim().is_empty() {
        ensure!(
            Path::new(cfg.identity_file.trim()).is_file(),
            "SFTP private key file not found"
        );
    }
    Ok(())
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
    use std::process::Stdio;
    validate(cfg)?;
    let mut cmd = Command::new("sftp");
    cmd.args([
        "-q",
        "-b",
        "-",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=accept-new",
        "-o",
        "ConnectTimeout=10",
        "-P",
        &cfg.port.to_string(),
    ]);
    if !cfg.identity_file.is_empty() {
        cmd.args(["-o", "IdentitiesOnly=yes", "-i", cfg.identity_file]);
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
    let mut child = cmd.spawn().context("OpenSSH sftp client not available")?;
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

pub async fn upload_file(cfg: &SftpConfig<'_>, local: &Path, remote_name: &str) -> Result<String> {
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
    batch(cfg, &commands, 3600).await?;
    Ok(format!(
        "{}/{remote_name}",
        cfg.remote_dir.trim_end_matches('/')
    ))
}

pub async fn download(cfg: &SftpConfig<'_>, name: &str, dest: &Path, size: u64) -> Result<()> {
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

pub async fn delete_file(cfg: &SftpConfig<'_>, remote_path: &str) -> Result<()> {
    let name = remote_path
        .strip_prefix(&format!("{}/", cfg.remote_dir.trim_end_matches('/')))
        .context("remote path changed")?;
    filename(name)?;
    batch(cfg, &format!("rm {remote_path}\n"), 30).await
}

pub async fn test_connection(cfg: &SftpConfig<'_>) -> Result<()> {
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
    fn parses_sftp_endpoints_and_normalizes_remote_dirs() {
        assert_eq!(
            parse_host_port("backup.example.com:2222", 22),
            ("backup.example.com".into(), 2222)
        );
        assert_eq!(
            parse_host_port("sftp://10.0.0.5", 22),
            ("10.0.0.5".into(), 22)
        );
        assert_eq!(
            parse_host_port("[2001:db8::1]:2200", 22),
            ("2001:db8::1".into(), 2200)
        );
        assert_eq!(normalize_remote_dir("armilore"), "/armilore");
        assert_eq!(normalize_remote_dir("/srv/backups/"), "/srv/backups");
        assert_eq!(normalize_remote_dir(""), "/var/backups/armilore");
    }
}
