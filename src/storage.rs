//! Unified remote backup storage dispatcher supporting S3 / MinIO / OSS / COS / R2,
//! WebDAV, and SFTP.

pub mod s3;
pub mod sftp;
pub mod webdav;

use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorageTarget {
    pub id: i64,
    pub name: String,
    pub kind: String,
    pub endpoint: String,
    pub bucket: String,
    pub region: String,
    pub prefix: String,
    pub username: String,
    pub secret: String,
    pub extra: Value,
}

fn prefixed_key(prefix: &str, filename: &str) -> String {
    let p = prefix.trim().trim_matches('/');
    if p.is_empty() {
        filename.to_string()
    } else {
        format!("{p}/{filename}")
    }
}

fn use_virtual_host(target: &StorageTarget) -> bool {
    if let Some(explicit) = target.extra["virtual_host"].as_bool() {
        return explicit;
    }
    matches!(target.kind.as_str(), "oss" | "cos")
}

pub async fn upload_backup(
    cert_dir: &Path,
    target: &StorageTarget,
    local_file: &Path,
    filename: &str,
    sha256: &str,
) -> Result<String> {
    let key = prefixed_key(&target.prefix, filename);
    match target.kind.as_str() {
        "s3" | "oss" | "cos" | "r2" => {
            let cfg = s3::S3Config {
                endpoint: &target.endpoint,
                bucket: &target.bucket,
                region: &target.region,
                access_key: &target.username,
                secret_key: &target.secret,
                virtual_host: use_virtual_host(target),
            };
            s3::put_object(&cfg, &key, local_file, sha256).await?;
            Ok(format!("{}/{key}", target.bucket))
        }
        "webdav" => {
            webdav::put_object(
                &target.endpoint,
                &target.username,
                &target.secret,
                &key,
                local_file,
            )
            .await?;
            Ok(key)
        }
        "sftp" => {
            let fallback_port = target.extra["port"].as_u64().unwrap_or(22).clamp(1, 65535) as u16;
            let (host, port) = sftp::parse_host_port(&target.endpoint, fallback_port);
            let remote_dir = sftp::normalize_remote_dir(&target.prefix);
            let key_file = sftp::resolve_identity_file(
                cert_dir,
                target.id,
                target.extra["identity_file"].as_str().unwrap_or(""),
                &target.secret,
            )?;
            let cfg = sftp::SftpConfig {
                host: &host,
                port,
                user: target.username.trim(),
                remote_dir: &remote_dir,
                identity_file: key_file.as_deref().and_then(|p| p.to_str()).unwrap_or(""),
            };
            sftp::upload_file(&cfg, local_file, filename).await
        }
        other => bail!("unsupported storage target kind: {other}"),
    }
}

/// The ledger records the exact key used for the upload. Never silently
/// redirect a restore to a different bucket, prefix or remote directory.
pub async fn download_backup(
    cert_dir: &Path,
    target: &StorageTarget,
    remote: &str,
    filename: &str,
    dest: &Path,
    size: u64,
) -> Result<()> {
    let key = prefixed_key(&target.prefix, filename);
    ensure!(
        !key.split('/').any(|v| matches!(v, "." | "..")),
        "invalid object path"
    );
    match target.kind.as_str() {
        "s3" | "oss" | "cos" | "r2" => {
            ensure!(
                remote == format!("{}/{key}", target.bucket),
                "storage target changed"
            );
            let cfg = s3::S3Config {
                endpoint: &target.endpoint,
                bucket: &target.bucket,
                region: &target.region,
                access_key: &target.username,
                secret_key: &target.secret,
                virtual_host: use_virtual_host(target),
            };
            s3::download(&cfg, &key, dest, size).await
        }
        "webdav" => {
            ensure!(remote == key, "WebDAV path changed");
            webdav::download(
                &target.endpoint,
                &target.username,
                &target.secret,
                &key,
                dest,
                size,
            )
            .await
        }
        "sftp" => {
            let fallback = target.extra["port"].as_u64().unwrap_or(22).clamp(1, 65535) as u16;
            let (host, port) = sftp::parse_host_port(&target.endpoint, fallback);
            let dir = sftp::normalize_remote_dir(&target.prefix);
            ensure!(
                remote == format!("{}/{filename}", dir.trim_end_matches('/')),
                "SFTP path changed"
            );
            let identity = sftp::resolve_identity_file(
                cert_dir,
                target.id,
                target.extra["identity_file"].as_str().unwrap_or(""),
                &target.secret,
            )?;
            let cfg = sftp::SftpConfig {
                host: &host,
                port,
                user: target.username.trim(),
                remote_dir: &dir,
                identity_file: identity.as_deref().and_then(Path::to_str).unwrap_or(""),
            };
            sftp::download(&cfg, filename, dest, size).await
        }
        _ => bail!("unknown remote storage type"),
    }
}

pub async fn delete_remote(
    cert_dir: &Path,
    target: &StorageTarget,
    remote_path: &str,
) -> Result<()> {
    match target.kind.as_str() {
        "s3" | "oss" | "cos" | "r2" => {
            let key = remote_path
                .strip_prefix(&format!("{}/", target.bucket))
                .unwrap_or(remote_path);
            let cfg = s3::S3Config {
                endpoint: &target.endpoint,
                bucket: &target.bucket,
                region: &target.region,
                access_key: &target.username,
                secret_key: &target.secret,
                virtual_host: use_virtual_host(target),
            };
            s3::delete_object(&cfg, key).await
        }
        "webdav" => {
            webdav::delete_object(
                &target.endpoint,
                &target.username,
                &target.secret,
                remote_path,
            )
            .await
        }
        "sftp" => {
            let fallback_port = target.extra["port"].as_u64().unwrap_or(22).clamp(1, 65535) as u16;
            let (host, port) = sftp::parse_host_port(&target.endpoint, fallback_port);
            let remote_dir = sftp::normalize_remote_dir(&target.prefix);
            let key_file = sftp::resolve_identity_file(
                cert_dir,
                target.id,
                target.extra["identity_file"].as_str().unwrap_or(""),
                &target.secret,
            )?;
            let cfg = sftp::SftpConfig {
                host: &host,
                port,
                user: target.username.trim(),
                remote_dir: &remote_dir,
                identity_file: key_file.as_deref().and_then(|p| p.to_str()).unwrap_or(""),
            };
            sftp::delete_file(&cfg, remote_path).await
        }
        _ => Ok(()),
    }
}

pub async fn test_target(cert_dir: &Path, target: &StorageTarget) -> Result<()> {
    match target.kind.as_str() {
        "s3" | "oss" | "cos" | "r2" => {
            let cfg = s3::S3Config {
                endpoint: &target.endpoint,
                bucket: &target.bucket,
                region: &target.region,
                access_key: &target.username,
                secret_key: &target.secret,
                virtual_host: use_virtual_host(target),
            };
            s3::test_connection(&cfg).await
        }
        "webdav" => {
            webdav::test_connection(&target.endpoint, &target.username, &target.secret).await
        }
        "sftp" => {
            let fallback_port = target.extra["port"].as_u64().unwrap_or(22).clamp(1, 65535) as u16;
            let (host, port) = sftp::parse_host_port(&target.endpoint, fallback_port);
            let remote_dir = sftp::normalize_remote_dir(&target.prefix);
            let key_file = sftp::resolve_identity_file(
                cert_dir,
                target.id,
                target.extra["identity_file"].as_str().unwrap_or(""),
                &target.secret,
            )?;
            let cfg = sftp::SftpConfig {
                host: &host,
                port,
                user: target.username.trim(),
                remote_dir: &remote_dir,
                identity_file: key_file.as_deref().and_then(|p| p.to_str()).unwrap_or(""),
            };
            sftp::test_connection(&cfg).await
        }
        other => bail!("unsupported storage kind: {other}"),
    }
}
