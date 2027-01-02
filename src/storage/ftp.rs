//! Explicit plaintext FTP targets only. Passive data always uses the pinned
//! control peer. Neither remote reply text nor credentials go into task logs.
use super::StorageTarget;
use anyhow::{Context, Result, bail, ensure};
use std::{path::Path, time::Duration};
use tokio::{
    io::{self, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
};

pub(super) enum Action<'a> {
    Test,
    Upload(&'a Path),
    Download(&'a Path, u64),
    Delete,
}

fn safe_path(s: &str) -> bool {
    s.len() <= 1024
        && s.split('/').all(|p| {
            !matches!(p, "" | "." | "..")
                && !p.starts_with('-')
                && p.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
}
pub(super) fn validate(cfg: &StorageTarget) -> Result<()> {
    ensure!(
        cfg.extra.port.is_some_and(|p| p > 0)
            && !cfg.endpoint.is_empty()
            && cfg.endpoint.len() <= 253
            && cfg
                .endpoint
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b":.-".contains(&b)),
        "invalid FTP address"
    );
    ensure!(
        !cfg.username.is_empty()
            && cfg.username.len() <= 128
            && cfg.secret.len() <= 1024
            && !cfg
                .username
                .chars()
                .chain(cfg.secret.chars())
                .any(char::is_control),
        "invalid FTP credentials"
    );
    ensure!(
        cfg.prefix.is_empty() || safe_path(&cfg.prefix),
        "invalid FTP prefix"
    );
    Ok(())
}
struct Control(BufReader<TcpStream>);
impl Control {
    async fn read(&mut self) -> Result<(u16, String)> {
        let mut code = None;
        for _ in 0..64 {
            let mut line = Vec::new();
            (&mut self.0)
                .take(4097)
                .read_until(b'\n', &mut line)
                .await?;
            ensure!(
                (4..=4096).contains(&line.len()) && line.ends_with(b"\n"),
                "invalid FTP response"
            );
            if code.is_none() {
                code = Some(std::str::from_utf8(&line[..3])?.parse::<u16>()?)
            }
            if line[3] == b' '
                && std::str::from_utf8(&line[..3])
                    .ok()
                    .and_then(|v| v.parse::<u16>().ok())
                    == code
            {
                return Ok((
                    code.context("missing FTP status")?,
                    String::from_utf8_lossy(&line).into_owned(),
                ));
            }
        }
        bail!("FTP response exceeds limit")
    }
    async fn command(&mut self, cmd: &str, allowed: &[u16]) -> Result<(u16, String)> {
        self.0
            .get_mut()
            .write_all(format!("{cmd}\r\n").as_bytes())
            .await?;
        let (code, text) = self.read().await?;
        ensure!(allowed.contains(&code), "FTP operation failed ({code})");
        Ok((code, text))
    }
    async fn passive(&mut self) -> Result<TcpStream> {
        let (code, line) = self
            .command("EPSV", &[229, 500, 501, 502, 504, 522])
            .await?;
        let port = if code == 229 {
            line.split_once("(|||")
                .and_then(|(_, v)| v.split('|').next())
                .context("invalid EPSV")?
                .parse::<u16>()?
        } else {
            let (_, line) = self.command("PASV", &[227]).await?;
            let fields = line
                .split_once('(')
                .and_then(|(_, v)| v.split(')').next())
                .context("invalid PASV")?
                .split(',')
                .map(|s| s.trim().parse::<u8>())
                .collect::<Result<Vec<_>, _>>()?;
            ensure!(fields.len() == 6, "invalid passive address");
            u16::from_be_bytes([fields[4], fields[5]])
        };
        ensure!(port >= 1024, "unsafe passive port");
        Ok(TcpStream::connect((self.0.get_ref().peer_addr()?.ip(), port)).await?)
    }
}

pub(super) async fn transfer(cfg: &StorageTarget, key: &str, action: Action<'_>) -> Result<()> {
    validate(cfg)?;
    ensure!(
        safe_path(key) || matches!(action, Action::Test),
        "invalid FTP object"
    );
    let port = cfg.extra.port.context("missing FTP port")?;
    let mut control = tokio::time::timeout(Duration::from_secs(20), async {
        let ip = crate::http_client::public_address(&cfg.endpoint, port).await?;
        let mut c = Control(BufReader::new(TcpStream::connect((ip, port)).await?));
        ensure!(c.read().await?.0 == 220, "FTP not available");
        if c.command(&format!("USER {}", cfg.username), &[230, 331])
            .await?
            .0
            == 331
        {
            c.command(&format!("PASS {}", cfg.secret), &[230]).await?;
        }
        c.command("TYPE I", &[200]).await?;
        Ok::<_, anyhow::Error>(c)
    })
    .await??;
    tokio::time::timeout(Duration::from_secs(3600), async {
        match action {
            Action::Test => {
                control.command("PWD", &[257]).await?;
            }
            Action::Delete => {
                control.command(&format!("DELE {key}"), &[250]).await?;
            }
            Action::Upload(path) => {
                let mut file = tokio::fs::File::from_std(super::open_source(path)?);
                let mut dir = String::new();
                for part in cfg.prefix.split('/').filter(|v| !v.is_empty()) {
                    if !dir.is_empty() {
                        dir.push('/')
                    }
                    dir.push_str(part);
                    control
                        .command(&format!("MKD {dir}"), &[250, 257, 550, 521])
                        .await?;
                }
                let mut data = control.passive().await?;
                control.command(&format!("STOR {key}"), &[125, 150]).await?;
                io::copy(&mut file, &mut data).await?;
                data.shutdown().await?;
                drop(data);
                ensure!(
                    matches!(control.read().await?.0, 226 | 250),
                    "FTP upload incomplete"
                );
            }
            Action::Download(path, size) => {
                let data = control.passive().await?;
                control.command(&format!("RETR {key}"), &[125, 150]).await?;
                let mut file = tokio::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .custom_flags(libc::O_NOFOLLOW)
                    .open(path)
                    .await?;
                ensure!(
                    io::copy(&mut data.take(size.saturating_add(1)), &mut file).await? == size,
                    "FTP length mismatch"
                );
                file.sync_all().await?;
                ensure!(
                    matches!(control.read().await?.0, 226 | 250),
                    "FTP download incomplete"
                );
            }
        }
        Ok::<_, anyhow::Error>(())
    })
    .await?
}
