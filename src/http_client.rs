//! Lightweight async HTTP/1.1 + TLS + mTLS client built directly on `hyper` and
//! `tokio-rustls`. Supports system CA verification for ACME / S3 / WebDAV / DNS APIs,
//! mutual TLS client certificates for Master ↔ Agent RPC, and strict SSRF IP checks.

mod endpoint;
mod tls;

use crate::ops::stream::{FileRead, file_chunks};
use anyhow::{Context, Result, bail, ensure};
use axum::body::Body;
use endpoint::resolve_target;
pub(crate) use endpoint::{public_address, public_endpoint};
use http_body_util::BodyExt;
use hyper::header::{HeaderName, HeaderValue};
use hyper::{Method, Request, Uri};
use hyper_util::rt::TokioIo;
use rustls::ClientConfig;
use rustls::pki_types::ServerName;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::net::IpAddr;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
pub(crate) use tls::mtls_config;
pub(crate) use tls::system_tls;
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;

const DEFAULT_MAX_BODY: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct HttpRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub timeout_secs: u64,
    pub max_response_bytes: usize,
    pub block_private_ips: bool,
}

impl HttpRequest {
    pub fn new(method: impl Into<String>, url: impl Into<String>) -> Self {
        Self {
            method: method.into(),
            url: url.into(),
            headers: Vec::new(),
            body: Vec::new(),
            timeout_secs: 20,
            max_response_bytes: DEFAULT_MAX_BODY,
            block_private_ips: false,
        }
    }

    pub fn header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }

    pub fn body(mut self, body: impl Into<Vec<u8>>) -> Self {
        self.body = body.into();
        self
    }
}

#[derive(Debug, Clone)]
pub struct HttpResponse {
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}

impl HttpResponse {
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    pub fn header(&self, key: &str) -> Option<&str> {
        self.headers
            .get(&key.to_ascii_lowercase())
            .map(String::as_str)
    }
}

// Callers that record diagnostics can classify failures without recording
// underlying DNS addresses, headers or transport error strings.
#[derive(Debug)]
pub(crate) enum Failure {
    Lookup(String),
    Blocked(IpAddr),
    TooLarge(usize),
    Tls(&'static str),
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Lookup(host) => write!(f, "DNS lookup failed for {host}"),
            Self::Blocked(addr) => write!(
                f,
                "refusing connection to private or reserved address {addr}"
            ),
            Self::TooLarge(limit) => write!(f, "response exceeded {limit} byte safety limit"),
            Self::Tls(message) => f.write_str(message),
        }
    }
}
impl std::error::Error for Failure {}

async fn file_body(path: &Path) -> Result<(Body, u64)> {
    let path = path.to_owned();
    let file = tokio::fs::File::from_std(
        tokio::task::spawn_blocking(move || crate::ops::reader::open(path)).await??,
    );
    let meta = file.metadata().await?;
    ensure!(meta.is_file(), "expected a regular file");
    let size = meta.len();
    Ok((
        Body::from_stream(file_chunks(file, size, FileRead::Snapshot(meta))),
        size,
    ))
}

/// A read-back check consumes the same bounded body as a download but
/// streams it into SHA-256 without allocating another copy on disk.
#[derive(Clone, Copy)]
pub(crate) enum Download<'a> {
    File(&'a Path),
    Verify(&'a str),
}

async fn exchange(
    req: &HttpRequest,
    tls_config: Option<Arc<ClientConfig>>,
    file: Option<&Path>,
    response_wait_limit: u64,
) -> Result<hyper::Response<hyper::body::Incoming>> {
    let uri: Uri = req.url.parse().context("invalid request URL")?;
    let scheme = uri.scheme_str().unwrap_or("");
    ensure!(
        matches!(scheme, "http" | "https"),
        "URL scheme must be http or https"
    );
    let host = uri
        .host()
        .context("URL missing host")?
        .trim_matches(['[', ']'])
        .to_string();
    let default_port = if scheme == "https" { 443 } else { 80 };
    let port = uri.port_u16().unwrap_or(default_port);

    let timeout = Duration::from_secs(req.timeout_secs.clamp(2, 180));
    let addr = tokio::time::timeout(timeout, resolve_target(&host, port, req.block_private_ips))
        .await
        .context("DNS resolution timed out")??;
    let tcp = tokio::time::timeout(timeout, TcpStream::connect(addr))
        .await
        .context("TCP connect timed out")?
        .with_context(|| format!("connect to {host}:{port}"))?;

    let path_and_query = uri.path_and_query().map(|pq| pq.as_str()).unwrap_or("/");
    let host_header = uri.authority().context("missing HTTP authority")?.as_str();
    ensure!(
        !host_header.contains('@'),
        "URL credentials are not supported"
    );

    let method: Method = req.method.parse().context("invalid HTTP method")?;
    let mut builder = Request::builder()
        .method(method)
        .uri(path_and_query)
        .header("host", host_header);
    if !req
        .headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
    {
        builder = builder.header(
            "user-agent",
            format!("Armilore/{}", env!("CARGO_PKG_VERSION")),
        );
    }
    for (k, v) in &req.headers {
        let name = HeaderName::from_bytes(k.as_bytes()).context("invalid header name")?;
        let val = HeaderValue::from_str(v).context("invalid header value")?;
        builder = builder.header(name, val);
    }
    let (payload, write_timeout) = if let Some(file) = file {
        let (body, len) = file_body(file).await?;
        builder = builder.header("content-length", len);
        (body, Duration::from_secs(3600))
    } else {
        (
            Body::from(req.body.clone()),
            Duration::from_secs(req.timeout_secs.clamp(2, response_wait_limit)),
        )
    };
    let hyper_req = builder.body(payload).context("build HTTP request")?;

    if scheme == "https" {
        let cfg = tls_config.context("TLS config required for https")?;
        let connector = TlsConnector::from(cfg);
        let server_name = ServerName::try_from(host.clone())
            .map_err(|_| anyhow::anyhow!("invalid TLS server name: {host}"))?;
        let tls_stream = tokio::time::timeout(timeout, connector.connect(server_name, tcp))
            .await
            .context("TLS handshake timed out")?
            .context(Failure::Tls("TLS handshake failed"))?;
        transmit(tls_stream, hyper_req, write_timeout).await
    } else {
        transmit(tcp, hyper_req, write_timeout).await
    }
}

async fn transmit(
    stream: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    request: Request<Body>,
    timeout: Duration,
) -> Result<hyper::Response<hyper::body::Incoming>> {
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
        .await
        .context("HTTP/1.1 handshake failed")?;
    tokio::spawn(async move {
        let _ = connection.await;
    });
    tokio::time::timeout(timeout, sender.send_request(request))
        .await
        .context("HTTP request timed out")?
        .context("HTTP request failed")
}

async fn send_with_tls(
    req: &HttpRequest,
    tls_config: Option<Arc<ClientConfig>>,
    file: Option<&Path>,
    download: Option<(Download<'_>, u64)>,
    response_wait_limit: u64,
) -> Result<HttpResponse> {
    let timeout = Duration::from_secs(req.timeout_secs.clamp(2, 180));
    let mut resp = exchange(req, tls_config, file, response_wait_limit).await?;
    let status = resp.status().as_u16();
    let mut headers = BTreeMap::new();
    for (k, v) in resp.headers() {
        if let Ok(s) = v.to_str() {
            headers.insert(k.as_str().to_ascii_lowercase(), s.to_string());
        }
    }

    if let Some((dest, expected)) = download {
        use tokio::io::AsyncWriteExt;
        ensure!(status == 200, "download failed (HTTP {status})");
        let declared = headers
            .get("content-length")
            .map(|s| s.parse::<u64>())
            .transpose()?;
        if let Some(size) = declared {
            ensure!(expected == size, "remote object has changed size");
        }
        let mut out = match dest {
            Download::File(path) => {
                let mut opts = tokio::fs::OpenOptions::new();
                opts.write(true).create_new(true);
                opts.mode(0o600);
                Some(opts.open(path).await?)
            }
            Download::Verify(_) => None,
        };
        let mut hash = Sha256::new();
        let mut remaining = expected;
        while let Some(frame) = tokio::time::timeout(timeout, resp.body_mut().frame())
            .await
            .context("cloud transfer stalled")?
        {
            let frame = frame.context("read cloud response")?;
            if let Some(chunk) = frame.data_ref() {
                remaining = remaining
                    .checked_sub(chunk.len() as u64)
                    .context("download exceeded size limit")?;
                if let Some(out) = &mut out {
                    out.write_all(chunk).await?;
                } else {
                    hash.update(chunk);
                }
            }
        }
        ensure!(remaining == 0, "incomplete download");
        if let Some(out) = &mut out {
            out.flush().await?;
            out.sync_all().await?;
        } else if let Download::Verify(sha) = dest {
            ensure!(
                hex::encode(hash.finalize()) == sha,
                "cloud backup checksum mismatch"
            );
        }
        return Ok(HttpResponse {
            status,
            headers,
            body: Vec::new(),
        });
    }
    let limit = req.max_response_bytes.max(1024);
    let mut body = Vec::new();
    let read_res = tokio::time::timeout(timeout, async {
        while let Some(frame) = resp.body_mut().frame().await {
            let frame = frame.context("read response frame")?;
            if let Some(chunk) = frame.data_ref() {
                ensure!(body.len() + chunk.len() <= limit, Failure::TooLarge(limit));
                body.extend_from_slice(chunk);
            }
        }
        Ok::<(), anyhow::Error>(())
    })
    .await;
    match read_res {
        Ok(Ok(())) => Ok(HttpResponse {
            status,
            headers,
            body,
        }),
        Ok(Err(e)) => Err(e),
        Err(_) => bail!("reading HTTP response timed out"),
    }
}

/// Sends an HTTP or HTTPS request verified against system CA roots.
pub async fn send(req: &HttpRequest) -> Result<HttpResponse> {
    send_body(req, None, None).await
}

pub async fn send_file(req: &HttpRequest, path: &Path) -> Result<HttpResponse> {
    ensure!(
        req.method == "PUT" && req.body.is_empty(),
        "expected file upload"
    );
    send_body(req, Some(path), None).await
}

pub(crate) async fn download_object(
    req: &HttpRequest,
    dest: Download<'_>,
    size: u64,
) -> Result<()> {
    ensure!(
        req.method == "GET" && req.body.is_empty(),
        "expected object download"
    );
    tokio::time::timeout(
        Duration::from_secs(3600),
        send_body(req, None, Some((dest, size))),
    )
    .await
    .context("cloud download timed out")??;
    Ok(())
}

#[derive(Debug)]
pub(crate) struct RejectedRedirect;
impl std::fmt::Display for RejectedRedirect {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("invalid or disallowed download redirect")
    }
}
impl std::error::Error for RejectedRedirect {}

pub(crate) enum DownloadRequest<'a> {
    Head,
    Get(Option<(&'a url::Url, u64, &'a str)>),
}

/// Open a public URL without forwarding cookies, credentials or arbitrary request
/// headers. Each hop goes through the same DNS address check and TLS verification.
pub(crate) async fn public_download(
    url: &url::Url,
    request: DownloadRequest<'_>,
) -> Result<(url::Url, hyper::Response<hyper::body::Incoming>)> {
    // A filename lookup is always HEAD, even when redirected. Some signed links
    // are single-use, so never issue a speculative GET.
    let (method, range) = match request {
        DownloadRequest::Head => ("HEAD", None),
        DownloadRequest::Get(range) => ("GET", range),
    };
    let mut current = public_endpoint(url.as_str())?;
    for _ in 0..=5 {
        let mut req =
            HttpRequest::new(method, current.as_str()).header("accept-encoding", "identity");
        req.block_private_ips = true;
        req.timeout_secs = 30;
        if let Some((origin, start, etag)) = range
            && origin == &current
        {
            req = req
                .header("range", format!("bytes={start}-"))
                .header("if-range", etag);
        }
        let response = exchange(&req, system_tls(&req)?, None, 30).await?;
        if !matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            return Ok((current, response));
        }
        let location = response
            .headers()
            .get(hyper::header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .context(RejectedRedirect)?;
        let mut next = current.join(location).context(RejectedRedirect)?;
        next.set_fragment(None);
        ensure!(
            current.scheme() != "https" || next.scheme() == "https",
            RejectedRedirect
        );
        current = public_endpoint(next.as_str()).context(RejectedRedirect)?;
    }
    bail!(RejectedRedirect)
}

async fn send_body(
    req: &HttpRequest,
    file: Option<&Path>,
    download: Option<(Download<'_>, u64)>,
) -> Result<HttpResponse> {
    send_with_tls(req, system_tls(req)?, file, download, 1000).await
}

/// Sends an HTTPS request authenticated by mutual TLS (pinned CA + client certificate/key).
pub async fn send_mtls(
    req: &HttpRequest,
    ca_pem: &str,
    client_cert_pem: &str,
    client_key_pem: &str,
) -> Result<HttpResponse> {
    ensure!(
        req.url.starts_with("https://"),
        "mTLS requests require https://"
    );
    let cfg = mtls_config(ca_pem, client_cert_pem, client_key_pem)?;
    send_with_tls(req, Some(cfg), None, None, 2150).await
}
