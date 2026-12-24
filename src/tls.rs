use anyhow::Result;
use chrono::{Duration, Utc};
use rcgen::{CertificateParams, DistinguishedName, DnType, KeyPair, SanType};
use sha2::{Digest, Sha256};
use std::fs;
use std::net::IpAddr;
use std::path::Path;

#[derive(Debug, Clone, serde::Serialize)]
pub struct GeneratedCert {
    pub cert_pem: String,
    pub key_pem: String,
    pub fingerprint: String,
    pub not_after: i64,
    pub sans: Vec<String>,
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
    let der = cert.der();
    let fingerprint = hex::encode(Sha256::digest(der.as_ref()));

    Ok(GeneratedCert {
        cert_pem,
        key_pem,
        fingerprint,
        not_after: expiry.timestamp(),
        sans,
    })
}

pub fn ensure_panel_cert(cert_path: &Path, key_path: &Path, hosts: &[String]) -> Result<GeneratedCert> {
    if cert_path.exists() && key_path.exists() {
        let cert_pem = fs::read_to_string(cert_path)?;
        let key_pem = fs::read_to_string(key_path)?;
        let fingerprint = hex::encode(Sha256::digest(cert_pem.as_bytes()));
        return Ok(GeneratedCert {
            cert_pem,
            key_pem,
            fingerprint,
            not_after: (Utc::now() + Duration::days(365 * 20)).timestamp(),
            sans: hosts.to_vec(),
        });
    }
    let generated = generate_self_signed_20y(hosts)?;
    if let Some(p) = cert_path.parent() {
        fs::create_dir_all(p)?;
    }
    fs::write(cert_path, &generated.cert_pem)?;
    fs::write(key_path, &generated.key_pem)?;
    Ok(generated)
}
