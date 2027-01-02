//! Outbound TLS trust and client-certificate configuration.
use super::{Failure, HttpRequest};
use anyhow::{Context, Result, ensure};
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::{ClientConfig, RootCertStore};
use std::{path::Path, sync::Arc};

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
        let Ok(bundle) = Path::new(&path).canonicalize() else {
            continue;
        };
        let Ok(bytes) = crate::ops::reader::bytes(bundle) else {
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

pub(crate) fn system_tls(req: &HttpRequest) -> Result<Option<Arc<ClientConfig>>> {
    let tls_cfg = if req.url.starts_with("https://") {
        let roots = load_system_roots().context(Failure::Tls("unable to load system CA roots"))?;
        let cfg = ClientConfig::builder_with_provider(Arc::new(crate::tls::crypto_provider()))
            .with_safe_default_protocol_versions()
            .context("configure TLS versions")?
            .with_root_certificates(roots)
            .with_no_client_auth();
        Some(Arc::new(cfg))
    } else {
        None
    };
    Ok(tls_cfg)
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
