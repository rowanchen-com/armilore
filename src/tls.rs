//! Panel TLS: the rustls crypto provider, self-signed certificate generation and the panel
//! certificate files.

use crate::auth::sha256_hex;
use anyhow::Result;
use chrono::{Duration, Utc};
use rcgen::{CertificateParams, DistinguishedName, DnType, KeyPair, SanType};
use rustls::crypto::{CryptoProvider, aws_lc_rs};
use std::fs;
use std::net::IpAddr;
use std::path::Path;

/// aws-lc-rs, restricted to the key-exchange groups of the deprecated *ring* provider it
/// replaced (same order), so handshakes are unchanged. The cipher suites already match.
/// Dropping the `kx_groups` override would also offer post-quantum X25519MLKEM768.
pub fn crypto_provider() -> CryptoProvider {
    CryptoProvider {
        kx_groups: vec![
            aws_lc_rs::kx_group::SECP384R1,
            aws_lc_rs::kx_group::X25519,
            aws_lc_rs::kx_group::SECP256R1,
        ],
        ..aws_lc_rs::default_provider()
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct GeneratedCert {
    pub cert_pem: String,
    pub key_pem: String,
    pub fingerprint: String,
    pub not_after: i64,
    pub sans: Vec<String>,
}

/// Validate the actual leaf and key, independently of user-supplied metadata.
pub fn check_site_pair(cert: &str, key: &str, names: &[String]) -> Result<String> {
    use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, pem::PemObject};
    anyhow::ensure!(
        !cert.contains("PRIVATE KEY"),
        "private key supplied in certificate chain"
    );
    let chain = CertificateDer::pem_slice_iter(cert.as_bytes())
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let private = PrivateKeyDer::from_pem_slice(key.as_bytes())?;
    let pair = rustls::sign::CertifiedKey::from_der(chain, private, &crypto_provider())?;
    pair.keys_match()?;
    let leaf = pair.end_entity_cert()?;
    let parsed = rustls::server::ParsedCertificate::try_from(leaf)?;
    for name in names {
        rustls::client::verify_server_name(&parsed, &ServerName::try_from(name.as_str())?)
            .map_err(|_| anyhow::anyhow!("certificate does not cover {name}"))?;
    }
    Ok(sha256_hex(leaf.as_ref()))
}

/// OpenSSL receives only the public certificate on stdin. Never invent a validity period.
pub async fn certificate_dates(cert: &str) -> Result<(i64, i64)> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        let mut child = tokio::process::Command::new("openssl")
            .args(["x509", "-noout", "-dates"])
            .env("LC_ALL", "C")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        let end = cert
            .find("-----END CERTIFICATE-----")
            .ok_or_else(|| anyhow::anyhow!("missing certificate"))?
            + "-----END CERTIFICATE-----".len();
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow::anyhow!("cannot open openssl stdin"))?;
        stdin.write_all(&cert.as_bytes()[..end]).await?;
        stdin.write_all(b"\n").await?;
        drop(stdin);
        let out = child.wait_with_output().await?;
        anyhow::ensure!(out.status.success(), "cannot parse certificate dates");
        let dates = String::from_utf8(out.stdout)?;
        let read = |prefix: &str| -> Result<i64> {
            let date = dates
                .lines()
                .find_map(|line| line.strip_prefix(prefix))
                .ok_or_else(|| anyhow::anyhow!("missing certificate date"))?;
            Ok(
                chrono::NaiveDateTime::parse_from_str(date, "%b %e %T %Y GMT")?
                    .and_utc()
                    .timestamp(),
            )
        };
        Ok((read("notBefore=")?, read("notAfter=")?))
    })
    .await?
}

/// Generate a fresh unique 20-year self-signed ECDSA P-256 certificate for Armilore panel HTTPS.
pub fn generate_self_signed_20y(hosts: &[String]) -> Result<GeneratedCert> {
    let mut params = CertificateParams::default();
    let mut dn = DistinguishedName::new();
    dn.push(DnType::CommonName, "Armilore Panel");
    dn.push(DnType::OrganizationName, "Armilore");
    params.distinguished_name = dn;

    let now = Utc::now();
    let expiry = now + Duration::days(365 * 20);
    params.not_before = rcgen::date_time_ymd(
        now.format("%Y").to_string().parse().unwrap_or(2026),
        now.format("%m").to_string().parse().unwrap_or(1),
        now.format("%d").to_string().parse().unwrap_or(1),
    );
    params.not_after = rcgen::date_time_ymd(
        expiry.format("%Y").to_string().parse().unwrap_or(2046),
        expiry.format("%m").to_string().parse().unwrap_or(1),
        expiry.format("%d").to_string().parse().unwrap_or(1),
    );

    let mut sans = Vec::new();
    let mut all_hosts: Vec<String> = vec!["localhost".to_string(), "127.0.0.1".to_string()];
    for h in hosts {
        let trimmed = h.trim();
        if !trimmed.is_empty() && !all_hosts.iter().any(|x| x.eq_ignore_ascii_case(trimmed)) {
            all_hosts.push(trimmed.to_string());
        }
    }

    for h in &all_hosts {
        if let Ok(ip) = h.parse::<IpAddr>() {
            params.subject_alt_names.push(SanType::IpAddress(ip));
            sans.push(h.clone());
        } else if let Ok(dns) = h.clone().try_into() {
            params.subject_alt_names.push(SanType::DnsName(dns));
            sans.push(h.clone());
        }
    }

    let key_pair = KeyPair::generate()?;
    let cert = params.self_signed(&key_pair)?;
    let cert_pem = cert.pem();
    let key_pem = key_pair.serialize_pem();
    let fingerprint = sha256_hex(cert.der());

    Ok(GeneratedCert {
        cert_pem,
        key_pem,
        fingerprint,
        not_after: expiry
            .date_naive()
            .and_time(chrono::NaiveTime::MIN)
            .and_utc()
            .timestamp(),
        sans,
    })
}

/// Loads the panel certificate, generating and writing a self-signed one if either file is
/// missing.
pub fn ensure_panel_cert(
    cert_path: &Path,
    key_path: &Path,
    hosts: &[String],
) -> Result<GeneratedCert> {
    if cert_path.exists() && key_path.exists() {
        let cert_pem = fs::read_to_string(cert_path)?;
        let key_pem = fs::read_to_string(key_path)?;
        let fingerprint = sha256_hex(&cert_pem);
        return Ok(GeneratedCert {
            cert_pem,
            key_pem,
            fingerprint,
            not_after: (Utc::now() + Duration::days(365 * 20)).timestamp(),
            sans: hosts.to_vec(),
        });
    }
    let generated = generate_self_signed_20y(hosts)?;
    write_pem_pair(cert_path, key_path, &generated.cert_pem, &generated.key_pem)?;
    Ok(generated)
}

/// Writes a certificate and its key, creating the certificate's directory first.
pub fn write_pem_pair(
    cert_path: &Path,
    key_path: &Path,
    cert_pem: &str,
    key_pem: &str,
) -> std::io::Result<()> {
    if let Some(dir) = cert_path.parent() {
        fs::create_dir_all(dir)?;
    }
    fs::write(cert_path, cert_pem)?;
    fs::write(key_path, key_pem)
}
