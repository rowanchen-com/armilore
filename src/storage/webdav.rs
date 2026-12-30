//! WebDAV connections use the configured base collection and a relative key.
use crate::http_client::{self, HttpRequest};
use anyhow::{Result, ensure};
use base64::Engine;

pub(super) fn validate(endpoint: &str, user: &str) -> Result<()> {
    let uri = endpoint.parse::<hyper::Uri>()?;
    ensure!(
        matches!(uri.scheme_str(), Some("https" | "http"))
            && uri
                .authority()
                .is_some_and(|host| !host.as_str().contains('@') && !host.host().is_empty())
            && !endpoint.contains(['#', '?', '\\'])
            && !user.contains(':'),
        "invalid WebDAV base URL or username"
    );
    Ok(())
}

pub(super) struct Client<'a> {
    endpoint: &'a str,
    prefix: &'a str,
    auth: String,
}

impl<'a> Client<'a> {
    pub(super) fn new(target: &'a super::StorageTarget) -> Result<Self> {
        validate(&target.endpoint, &target.username)?;
        let credentials = base64::engine::general_purpose::STANDARD
            .encode(format!("{}:{}", target.username, target.secret));
        Ok(Self {
            endpoint: &target.endpoint,
            prefix: &target.prefix,
            auth: format!("Basic {credentials}"),
        })
    }

    fn request(&self, method: &str, key: &str) -> HttpRequest {
        let url = format!("{}/{}", self.endpoint, crate::ops::uri::path(key));
        HttpRequest::new(method, url).header("Authorization", &self.auth)
    }

    async fn collection(&self, key: &str) -> Result<u16> {
        let req = self.request("PROPFIND", key).header("Depth", "0");
        Ok(http_client::send(&req).await?.status)
    }

    // Only create folders below the configured base, never its parents.
    async fn ensure_prefix(&self) -> Result<()> {
        if self.prefix.is_empty() {
            return Ok(());
        }
        let status = self.collection(&format!("{}/", self.prefix)).await?;
        if status < 300 {
            return Ok(());
        }
        ensure!(
            status == 404,
            "WebDAV directory check failed (HTTP {status})"
        );
        let mut path = String::new();
        for part in self.prefix.split('/').filter(|s| !s.is_empty()) {
            path.push_str(part);
            path.push('/');
            let created = http_client::send(&self.request("MKCOL", &path))
                .await?
                .status;
            ensure!(
                created < 300 || (created == 405 && self.collection(&path).await? < 300),
                "WebDAV directory creation failed (HTTP {created})"
            );
        }
        Ok(())
    }

    pub(super) async fn upload(&self, key: &str, file: &std::path::Path) -> Result<()> {
        self.ensure_prefix().await?;
        let mut req = self
            .request("PUT", key)
            .header("Content-Type", "application/octet-stream");
        req.timeout_secs = 120;
        let resp = http_client::send_file(&req, file).await?;
        ensure!(
            resp.status < 300,
            "WebDAV PUT failed (HTTP {})",
            resp.status
        );
        Ok(())
    }

    pub(super) async fn download(
        &self,
        key: &str,
        dest: http_client::Download<'_>,
        size: u64,
    ) -> Result<()> {
        let mut req = self.request("GET", key);
        req.timeout_secs = 90;
        http_client::download_object(&req, dest, size).await
    }

    pub(super) async fn delete(&self, key: &str) -> Result<()> {
        let resp = http_client::send(&self.request("DELETE", key)).await?;
        ensure!(
            resp.status < 300 || resp.status == 404,
            "WebDAV DELETE failed (HTTP {})",
            resp.status
        );
        Ok(())
    }

    pub(super) async fn test_connection(&self) -> Result<()> {
        let status = self.collection("").await?;
        ensure!(status < 300, "WebDAV PROPFIND failed (HTTP {status})");
        self.ensure_prefix().await
    }
}
