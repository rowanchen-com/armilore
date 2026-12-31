//! Panel TLS: the rustls crypto provider, self-signed certificate generation and the panel
//! certificate files.

pub(crate) mod panel;

use crate::auth::sha256_hex;
use anyhow::Result;
use jiff::{SignedDuration, Timestamp, civil::DateTime, tz::TimeZone};
use rcgen::{CertificateParams, DistinguishedName, DnType, KeyPair, SanType};
use rustls::crypto::{CryptoProvider, aws_lc_rs};
use std::net::IpAddr;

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

pub struct GeneratedCert {
    pub cert_pem: String,
    pub key_pem: String,
    pub fingerprint: String,
    pub not_after: i64,
    pub sans: Vec<String>,
}

pub(crate) struct SiteCertificate {
    pub name: String,
    pub domains: Vec<String>,
    pub issuer: String,
    pub not_before: i64,
    pub not_after: i64,
}

/// Read only the first certificate, exactly as rustls does for the server identity.
/// A subject CN is a display label, never a substitute for a SAN.
pub(crate) fn site_certificate(pem: &str) -> Result<SiteCertificate> {
    use rustls::pki_types::{CertificateDer, pem::PemObject};
    use x509_parser::{extensions::GeneralName, parse_x509_certificate};

    let der = CertificateDer::from_pem_slice(pem.as_bytes())?;
    let (_, leaf) = parse_x509_certificate(der.as_ref())
        .map_err(|_| anyhow::anyhow!("invalid leaf certificate"))?;
    let verified = webpki::EndEntityCert::try_from(&der)?;
    let dns: std::collections::HashSet<_> = verified.valid_dns_names().collect();
    let mut domains = Vec::new();
    if let Some(san) = leaf.subject_alternative_name()? {
        for entry in &san.value.general_names {
            let host = match entry {
                GeneralName::DNSName(name) if dns.contains(name) => name.to_ascii_lowercase(),
                GeneralName::IPAddress(bytes) => match *bytes {
                    [a, b, c, d] => IpAddr::from([*a, *b, *c, *d]).to_string(),
                    bytes if bytes.len() == 16 => {
                        IpAddr::from(<[u8; 16]>::try_from(bytes)?).to_string()
                    }
                    _ => continue,
                },
                _ => continue,
            };
            domains.push(host);
        }
    }
    let name = leaf
        .subject()
        .iter_common_name()
        .filter_map(|cn| cn.as_str().ok())
        .map(str::trim)
        .find(|cn| !cn.is_empty())
        .map(str::to_owned)
        .or_else(|| domains.first().cloned())
        .ok_or_else(|| anyhow::anyhow!("certificate has no DNS or IP name"))?;
    Ok(SiteCertificate {
        name,
        domains,
        issuer: leaf.issuer().to_string(),
        not_before: leaf.validity().not_before.timestamp(),
        not_after: leaf.validity().not_after.timestamp(),
    })
}

/// Validate the actual leaf and key, independently of user-supplied metadata.
pub fn check_site_pair(cert: &str, key: &str, names: &[String]) -> Result<String> {
    let (fingerprint, missing) = site_pair_coverage(cert, key, names)?;
    if let Some(name) = missing.first() {
        anyhow::bail!("certificate does not cover {name}");
    }
    Ok(fingerprint)
}

/// Check all the names against the same parsed leaf. Uploaded domain labels
/// are optional and never decide whether a certificate can be deployed.
pub(crate) fn site_pair_coverage(
    cert: &str,
    key: &str,
    names: &[String],
) -> Result<(String, Vec<String>)> {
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
    let parsed = webpki::EndEntityCert::try_from(leaf)?;
    let mut missing = Vec::new();
    for name in names {
        // A certificate for one concrete host is not proof of wildcard
        // coverage. Require the wildcard SAN as well as normal verification.
        let concrete;
        let host = if let Some(zone) = name.strip_prefix("*.") {
            if !parsed
                .valid_dns_names()
                .any(|san| san.eq_ignore_ascii_case(name))
            {
                missing.push(name.clone());
                continue;
            }
            concrete = format!("a.{zone}");
            concrete.as_str()
        } else {
            name.strip_prefix('[')
                .and_then(|ip| ip.strip_suffix(']'))
                .unwrap_or(name)
        };
        let server_name = ServerName::try_from(host)?;
        if parsed
            .verify_is_valid_for_subject_name(&server_name)
            .is_err()
        {
            missing.push(name.clone());
        }
    }
    Ok((sha256_hex(leaf.as_ref()), missing))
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
            let parsed = DateTime::strptime("%b %e %T %Y GMT", date)?;
            Ok(TimeZone::UTC.to_timestamp(parsed)?.as_second())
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

    let now = Timestamp::now();
    let expiry = now.checked_add(SignedDuration::from_hours(24 * 365 * 20))?;
    let midnight = |t| {
        let date = TimeZone::UTC.to_datetime(t);
        rcgen::date_time_ymd(i32::from(date.year()), date.month() as u8, date.day() as u8)
    };
    params.not_before = midnight(now);
    params.not_after = midnight(expiry);
    let not_after = params.not_after.unix_timestamp();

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
        not_after,
        sans,
    })
}

#[cfg(test)]
mod website_coverage_tests {
    use super::*;

    #[test]
    fn website_metadata_uses_leaf_sans_not_subject_or_chain_names() {
        let leaf =
            generate_self_signed_20y(&["*.example.org".into(), "2001:db8::1".into()]).unwrap();
        let other = generate_self_signed_20y(&["other.test".into()]).unwrap();
        let chain = format!("{}\n{}", leaf.cert_pem, other.cert_pem);
        let parsed = site_certificate(&chain).unwrap();
        assert_eq!(parsed.name, "Armilore Panel");
        assert!(parsed.issuer.contains("Armilore"));
        assert_eq!(parsed.not_after, leaf.not_after);
        assert!(parsed.not_before < parsed.not_after);
        assert_eq!(
            parsed.domains,
            ["localhost", "127.0.0.1", "*.example.org", "2001:db8::1"]
        );
        assert!(check_site_pair(&chain, &other.key_pem, &[]).is_err());
        let hosts = [
            "app.example.org",
            "example.org",
            "a.b.example.org",
            "[2001:db8::1]",
            "other.test",
        ]
        .map(String::from);
        let (_, missing) = site_pair_coverage(&chain, &leaf.key_pem, &hosts).unwrap();
        assert_eq!(missing, ["example.org", "a.b.example.org", "other.test"]);
    }

    #[test]
    fn website_wildcard_requires_the_actual_wildcard_and_ip_uses_ip_san() {
        let leaf = generate_self_signed_20y(&["a.example.org".into(), "::1".into()]).unwrap();
        let (_, missing) = site_pair_coverage(
            &leaf.cert_pem,
            &leaf.key_pem,
            &["*.example.org".into(), "[::1]".into()],
        )
        .unwrap();
        assert_eq!(missing, ["*.example.org"]);
        let wildcard = generate_self_signed_20y(&["*.example.org".into()]).unwrap();
        let (_, missing) = site_pair_coverage(
            &wildcard.cert_pem,
            &wildcard.key_pem,
            &[
                "*.example.org".into(),
                "app.example.org".into(),
                "nested.app.example.org".into(),
            ],
        )
        .unwrap();
        assert_eq!(missing, ["nested.app.example.org"]);
    }
}
