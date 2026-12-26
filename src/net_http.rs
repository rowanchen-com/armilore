//! Lightweight async HTTP/1.1 + TLS + mTLS client built directly on `hyper` and
//! `tokio-rustls`. Supports system CA verification for ACME / S3 / WebDAV / DNS APIs,
//! mutual TLS client certificates for Master ↔ Agent RPC, and strict SSRF IP checks.

use anyhow::{Context, Result, bail, ensure};
use axum::body::Body;
use http_body_util::BodyExt;
use hyper::body::Bytes;
use hyper::header::{HeaderName, HeaderValue};
use hyper::{Method, Request, Uri};
use hyper_util::rt::TokioIo;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::{ClientConfig, RootCertStore};
use std::collections::BTreeMap;
use std::net::{IpAddr, SocketAddr};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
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

pub fn is_blocked_ssrf_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || v4.is_multicast()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_blocked_ssrf_ip(IpAddr::V4(v4));
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

fn load_system_roots() -> Result<RootCertStore> {
    let mut store = RootCertStore::empty();
    let mut candidates = Vec::new();
    if let Ok(custom) = std::env::var("SSL_CERT_FILE")
        && !custom.trim().is_empty()
    {
        candidates.push(custom);
    }
    for path in [
        "/etc/ssl/certs/ca-certificates.crt",
        "/etc/pki/tls/certs/ca-bundle.crt",
        "/etc/ssl/ca-bundle.pem",
        "/etc/ssl/cert.pem",
    ] {
        candidates.push(path.to_string());
    }
    let mut loaded = 0usize;
    for path in candidates {
        if !Path::new(&path).is_file() {
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else {
            continue;
        };
        for cert in CertificateDer::pem_slice_iter(&bytes).flatten() {
            if store.add(cert).is_ok() {
                loaded += 1;
            }
        }
        if loaded > 0 {
            break;
        }
    }
    ensure!(loaded > 0, "no system CA root bundle found");
    Ok(store)
}

fn load_ca_store(ca_pem: &str) -> Result<RootCertStore> {
    let mut store = RootCertStore::empty();
    let mut count = 0usize;
    for cert in CertificateDer::pem_slice_iter(ca_pem.as_bytes()) {
        store.add(cert.context("invalid CA certificate PEM")?)?;
        count += 1;
    }
    ensure!(count > 0, "CA bundle contains no certificates");
    Ok(store)
}

fn load_client_identity(
    cert_pem: &str,
    key_pem: &str,
) -> Result<(Vec<CertificateDer<'static>>, PrivateKeyDer<'static>)> {
    let certs: Vec<CertificateDer<'static>> = CertificateDer::pem_slice_iter(cert_pem.as_bytes())
        .collect::<std::result::Result<_, _>>()
        .context("invalid client certificate PEM")?;
    ensure!(!certs.is_empty(), "client certificate PEM is empty");
    let key = PrivateKeyDer::from_pem_slice(key_pem.as_bytes())
        .context("invalid or missing client private key PEM")?;
    Ok((certs, key))
}

async fn resolve_target(host: &str, port: u16, block_private_ips: bool) -> Result<SocketAddr> {
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .with_context(|| format!("DNS lookup failed for {host}"))?
        .collect();
    ensure!(!addrs.is_empty(), "no IP address resolved for {host}");
    if block_private_ips {
        for addr in &addrs {
            ensure!(
                !is_blocked_ssrf_ip(addr.ip()),
                "refusing connection to private or loopback address {}",
                addr.ip()
            );
        }
    }
    Ok(addrs[0])
}

pub(crate) async fn file_body(path: &Path) -> Result<(Body, u64)> {
    use tokio::io::AsyncReadExt;
    let file = tokio::fs::File::open(path).await?;
    let meta = file.metadata().await?;
    ensure!(meta.is_file(), "expected a regular file");
    let chunks = futures_util::stream::try_unfold(file, |mut file| async move {
        let mut buffer = vec![0; 128 * 1024];
        let count = file.read(&mut buffer).await?;
        buffer.truncate(count);
        Ok::<_, std::io::Error>((count > 0).then(|| (Bytes::from(buffer), file)))
    });
    Ok((Body::from_stream(chunks), meta.len()))
}

async fn send_with_tls(
    req: &HttpRequest,
    tls_config: Option<Arc<ClientConfig>>,
    file: Option<&Path>,
    download: Option<(&Path, Option<u64>)>,
) -> Result<HttpResponse> {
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
        .header("host", host_header)
        .header(
            "user-agent",
            format!("Armilore/{}", env!("CARGO_PKG_VERSION")),
        );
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
            Duration::from_secs(req.timeout_secs.clamp(2, 1000)),
        )
    };
    let hyper_req = builder.body(payload).context("build HTTP request")?;

    let mut resp = if scheme == "https" {
        let cfg = tls_config.context("TLS config required for https")?;
        let connector = TlsConnector::from(cfg);
        let server_name = ServerName::try_from(host.clone())
            .map_err(|_| anyhow::anyhow!("invalid TLS server name: {host}"))?;
        let tls_stream = tokio::time::timeout(timeout, connector.connect(server_name, tcp))
            .await
            .context("TLS handshake timed out")?
            .context("TLS handshake failed")?;
        let io = TokioIo::new(tls_stream);
        let (mut sender, conn) = hyper::client::conn::http1::handshake(io)
            .await
            .context("HTTP/1.1 handshake failed")?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        tokio::time::timeout(write_timeout, sender.send_request(hyper_req))
            .await
            .context("HTTP request timed out")?
            .context("HTTP request failed")?
    } else {
        let io = TokioIo::new(tcp);
        let (mut sender, conn) = hyper::client::conn::http1::handshake(io)
            .await
            .context("HTTP/1.1 handshake failed")?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        tokio::time::timeout(write_timeout, sender.send_request(hyper_req))
            .await
            .context("HTTP request timed out")?
            .context("HTTP request failed")?
    };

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
        let limit = expected.unwrap_or(req.max_response_bytes as u64);
        let declared = headers
            .get("content-length")
            .map(|s| s.parse::<u64>())
            .transpose()?;
        if let Some(size) = declared {
            ensure!(
                expected.is_none_or(|n| n == size),
                "remote object has changed size"
            );
            ensure!(size <= limit, "download exceeds {limit} byte safety limit");
        }
        let mut opts = tokio::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        opts.mode(0o600);
        let mut out = opts.open(dest).await?;
        let mut remaining = limit;
        while let Some(frame) = tokio::time::timeout(timeout, resp.body_mut().frame())
            .await
            .context("cloud transfer stalled")?
        {
            let frame = frame.context("read cloud response")?;
            if let Some(chunk) = frame.data_ref() {
                remaining = remaining
                    .checked_sub(chunk.len() as u64)
                    .context("download exceeded size limit")?;
                out.write_all(chunk).await?;
            }
        }
        ensure!(
            expected.or(declared).is_none_or(|n| n == limit - remaining),
            "incomplete download"
        );
        out.flush().await?;
        out.sync_all().await?;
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
                ensure!(
                    body.len() + chunk.len() <= limit,
                    "response exceeded {limit} byte safety limit"
                );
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

pub async fn download_file(req: &HttpRequest, dest: &Path, size: u64) -> Result<()> {
    ensure!(
        req.method == "GET" && req.body.is_empty(),
        "expected object download"
    );
    tokio::time::timeout(
        Duration::from_secs(3600),
        send_body(req, None, Some((dest, Some(size)))),
    )
    .await
    .context("cloud download timed out")??;
    Ok(())
}

/// Stream untrusted downloads to a fresh staging path without preallocation.
pub(crate) async fn download_limited(req: &HttpRequest, dest: &Path) -> Result<()> {
    ensure!(
        req.method == "GET"
            && req.body.is_empty()
            && req.block_private_ips
            && req.max_response_bytes > 0,
        "invalid download request"
    );
    tokio::time::timeout(
        Duration::from_secs(req.timeout_secs.clamp(2, 180)),
        send_body(req, None, Some((dest, None))),
    )
    .await
    .context("remote download timed out")??;
    Ok(())
}

async fn send_body(
    req: &HttpRequest,
    file: Option<&Path>,
    download: Option<(&Path, Option<u64>)>,
) -> Result<HttpResponse> {
    let tls_cfg = if req.url.starts_with("https://") {
        let roots = load_system_roots()?;
        let cfg = ClientConfig::builder_with_provider(Arc::new(crate::tls::crypto_provider()))
            .with_safe_default_protocol_versions()
            .context("configure TLS versions")?
            .with_root_certificates(roots)
            .with_no_client_auth();
        Some(Arc::new(cfg))
    } else {
        None
    };
    send_with_tls(req, tls_cfg, file, download).await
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
    send_with_tls(req, Some(cfg), None, None).await
}

pub(crate) fn mtls_config(
    ca_pem: &str,
    client_cert_pem: &str,
    client_key_pem: &str,
) -> Result<Arc<ClientConfig>> {
    let roots = load_ca_store(ca_pem)?;
    let (certs, key) = load_client_identity(client_cert_pem, client_key_pem)?;
    let cfg = ClientConfig::builder_with_provider(Arc::new(crate::tls::crypto_provider()))
        .with_safe_default_protocol_versions()
        .context("configure mTLS versions")?
        .with_root_certificates(roots)
        .with_client_auth_cert(certs, key)
        .context("configure mTLS client certificate")?;
    Ok(Arc::new(cfg))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    #[test]
    fn ssrf_guard_blocks_loopback_private_and_link_local() {
        assert!(is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::LOCALHOST)));
        assert!(is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1))));
        assert!(is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::new(
            169, 254, 169, 254
        ))));
        assert!(is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::new(
            192, 168, 1, 10
        ))));
        assert!(is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1))));
        assert!(is_blocked_ssrf_ip(IpAddr::V6(Ipv6Addr::LOCALHOST)));
        assert!(!is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1))));
        assert!(!is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::new(
            93, 184, 216, 34
        ))));
    }
}
