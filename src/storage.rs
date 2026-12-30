//! All remote operations resolve the same provider settings and ledger key.

mod s3;
mod sftp;
pub mod targets;
mod webdav;

use crate::http_client::Download;
use anyhow::{Result, bail, ensure};
use std::path::Path;
pub use targets::StorageTarget;

enum Client<'a> {
    S3(s3::S3Config<'a>),
    WebDav(webdav::Client<'a>),
    Sftp(sftp::SftpConfig<'a>),
}

impl StorageTarget {
    fn client(&self, cert_dir: &Path) -> Result<Client<'_>> {
        Ok(match self.kind.as_str() {
            "s3" | "oss" | "cos" | "r2" => Client::S3(s3::S3Config {
                endpoint: &self.endpoint,
                bucket: &self.bucket,
                region: &self.region,
                access_key: &self.username,
                secret_key: &self.secret,
                virtual_host: self.extra.virtual_host.unwrap_or(false),
            }),
            "webdav" => Client::WebDav(webdav::Client::new(self)?),
            "sftp" => Client::Sftp(sftp::SftpConfig::open(self, cert_dir)?),
            _ => bail!("unknown storage type"),
        })
    }

    fn key(&self, filename: &str) -> Result<String> {
        ensure!(
            !filename.is_empty()
                && !filename.contains(['/', '\\'])
                && !filename.starts_with('.')
                && !self
                    .prefix
                    .split('/')
                    .any(|part| matches!(part, "." | "..")),
            "invalid object path"
        );
        if self.kind == "sftp" {
            return Ok(filename.to_owned());
        }
        let prefix = self.prefix.trim_matches('/');
        Ok(if prefix.is_empty() {
            filename.to_owned()
        } else {
            format!("{prefix}/{filename}")
        })
    }
}

impl Client<'_> {
    fn remote_path(&self, key: &str) -> String {
        match self {
            Self::S3(cfg) => format!("{}/{key}", cfg.bucket),
            Self::WebDav(_) => key.to_owned(),
            Self::Sftp(cfg) => {
                let dir = cfg.remote_dir.trim_end_matches('/');
                if dir.is_empty() {
                    format!("/{key}")
                } else {
                    format!("{dir}/{key}")
                }
            }
        }
    }

    fn check_path(&self, key: &str, recorded: &str) -> Result<()> {
        ensure!(
            self.remote_path(key) == recorded,
            "storage target or remote key changed"
        );
        Ok(())
    }
}

pub async fn upload_backup(
    cert_dir: &Path,
    target: &StorageTarget,
    local_file: &Path,
    filename: &str,
    sha256: &str,
) -> Result<String> {
    let key = target.key(filename)?;
    let client = target.client(cert_dir)?;
    match &client {
        Client::S3(cfg) => s3::put_object(cfg, &key, local_file, sha256).await?,
        Client::WebDav(cfg) => cfg.upload(&key, local_file).await?,
        Client::Sftp(cfg) => sftp::upload_file(cfg, local_file, filename).await?,
    }
    Ok(client.remote_path(&key))
}

pub(crate) async fn download_backup(
    cert_dir: &Path,
    target: &StorageTarget,
    remote: &str,
    filename: &str,
    dest: Download<'_>,
    size: u64,
) -> Result<()> {
    let key = target.key(filename)?;
    let client = target.client(cert_dir)?;
    client.check_path(&key, remote)?;
    match client {
        Client::S3(cfg) => s3::download(&cfg, &key, dest, size).await,
        Client::WebDav(cfg) => cfg.download(&key, dest, size).await,
        Client::Sftp(cfg) => {
            let Download::File(path) = dest else {
                bail!("SFTP verification requires private staging")
            };
            sftp::download(&cfg, filename, path, size).await
        }
    }
}

pub async fn delete_remote(
    cert_dir: &Path,
    target: &StorageTarget,
    remote_path: &str,
    filename: &str,
) -> Result<()> {
    let key = target.key(filename)?;
    let client = target.client(cert_dir)?;
    client.check_path(&key, remote_path)?;
    match client {
        Client::S3(cfg) => s3::delete_object(&cfg, &key).await,
        Client::WebDav(cfg) => cfg.delete(&key).await,
        Client::Sftp(cfg) => sftp::delete_file(&cfg, filename).await,
    }
}

pub async fn test_target(cert_dir: &Path, target: &StorageTarget) -> Result<()> {
    match target.client(cert_dir)? {
        Client::S3(cfg) => s3::test_connection(&cfg).await,
        Client::WebDav(cfg) => cfg.test_connection().await,
        Client::Sftp(cfg) => sftp::test_connection(&cfg).await,
    }
}
