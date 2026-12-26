//! WebDAV object upload, deletion, and connectivity verification over `net_http`.

use crate::net_http::{self, HttpRequest};
use anyhow::{Result, ensure};
use base64::Engine;

fn basic_auth(user: &str, pass: &str) -> String {
    format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(format!("{user}:{pass}"))
    )
}

fn target_url(endpoint: &str, key: &str) -> Result<String> {
    let ep = endpoint.trim().trim_end_matches('/');
    ensure!(
        ep.starts_with("https://") || ep.starts_with("http://"),
        "WebDAV endpoint must start with http:// or https://"
    );
    let clean_key = key.trim_start_matches('/');
    if clean_key.is_empty() {
        Ok(format!("{ep}/"))
    } else {
        Ok(format!("{ep}/{clean_key}"))
    }
}

pub async fn put_object(
    endpoint: &str,
    user: &str,
    pass: &str,
    key: &str,
    file: &std::path::Path,
) -> Result<()> {
    let url = target_url(endpoint, key)?;
    let mut req = HttpRequest::new("PUT", url)
        .header("Authorization", basic_auth(user, pass))
        .header("Content-Type", "application/octet-stream");
    req.timeout_secs = 120;
    let resp = net_http::send_file(&req, file).await?;
    ensure!(
        resp.status < 300,
        "WebDAV PUT failed (HTTP {}): {}",
        resp.status,
        resp.text()
    );
    Ok(())
}

pub async fn download(
    endpoint: &str,
    user: &str,
    pass: &str,
    key: &str,
    dest: &std::path::Path,
    size: u64,
) -> Result<()> {
    let mut req = HttpRequest::new("GET", target_url(endpoint, key)?)
        .header("Authorization", basic_auth(user, pass));
    req.timeout_secs = 90;
    net_http::download_file(&req, dest, size).await
}

pub async fn delete_object(endpoint: &str, user: &str, pass: &str, key: &str) -> Result<()> {
    let url = target_url(endpoint, key)?;
    let req = HttpRequest::new("DELETE", url).header("Authorization", basic_auth(user, pass));
    let resp = net_http::send(&req).await?;
    ensure!(
        resp.status < 300 || resp.status == 404,
        "WebDAV DELETE failed (HTTP {})",
        resp.status
    );
    Ok(())
}

pub async fn test_connection(endpoint: &str, user: &str, pass: &str) -> Result<()> {
    let url = target_url(endpoint, "")?;
    let req = HttpRequest::new("PROPFIND", url)
        .header("Authorization", basic_auth(user, pass))
        .header("Depth", "0");
    let resp = net_http::send(&req).await?;
    ensure!(
        resp.status < 300,
        "WebDAV PROPFIND failed (HTTP {})",
        resp.status
    );
    Ok(())
}
