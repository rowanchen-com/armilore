//! Panel TLS: the rustls crypto provider, self-signed certificate generation and the panel
//! certificate files.

pub(crate) mod ca;
pub(crate) mod panel;
pub(crate) mod publish;

use crate::auth::sha256_hex;
use anyhow::Result;
use jiff::Timestamp;
use rcgen::{CertificateParams, DistinguishedName, DnType, KeyPair};
use rustls::crypto::{CryptoProvider, aws_lc_rs};
use std::net::IpAddr;
use std::path::Path;

/// Atomic file replacement preserves existing permissions. Restrict legacy
/// private keys before overwriting them, without following links.
pub(crate) fn restrict_existing_key(path: &Path) -> Result<()> {
    use std::fs::{OpenOptions, Permissions};
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};

    let key = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(key) => key,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err.into()),
    };
    let meta = key.metadata()?;
    anyhow::ensure!(
        meta.is_file() && meta.nlink() == 1,
        "invalid private key file"
    );
    if meta.permissions().mode() & 0o7777 != 0o600 {
        key.set_permissions(Permissions::from_mode(0o600))?;
    }
    Ok(())
}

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

#[derive(Default)]
pub(crate) struct SiteCertificate {
    /// Display only. A CN fallback must never be treated as proof of coverage.
    pub primary_domain: String,
    pub domains: Vec<String>,
    pub other_domains: Vec<String>,
    pub subject_cn: String,
    pub subject_org: String,
    pub issuer: String,
    pub issuer_org: String,
    pub issuer_cn: String,
    pub key_algorithm: String,
    pub fingerprint: String,
    pub not_before: i64,
    pub not_after: i64,
}

fn first_attribute<'a, 'b: 'a>(
    attributes: impl Iterator<Item = &'a x509_parser::x509::AttributeTypeAndValue<'b>>,
) -> String {
    attributes
        .filter_map(|a| a.as_str().ok())
        .map(str::trim)
        .find(|value| !value.is_empty())
        .unwrap_or_default()
        .to_owned()
}

fn key_algorithm(key: &x509_parser::x509::SubjectPublicKeyInfo<'_>) -> String {
    use x509_parser::public_key::PublicKey;
    match key.parsed() {
        Ok(PublicKey::RSA(rsa)) => format!("RSA {}", rsa.key_size()),
        Ok(PublicKey::EC(ec)) => {
            let curve = key
                .algorithm
                .parameters
                .as_ref()
                .and_then(|param| param.as_oid().ok())
                .map(|oid| oid.to_id_string());
            match curve.as_deref() {
                Some("1.2.840.10045.3.1.7") => "ECDSA P-256".into(),
                Some("1.3.132.0.34") => "ECDSA P-384".into(),
                Some("1.3.132.0.35") => "ECDSA P-521".into(),
                Some("1.3.132.0.10") => "ECDSA secp256k1".into(),
                _ => format!("ECDSA {}", ec.key_size()),
            }
        }
        _ => match key.algorithm.algorithm.to_id_string().as_str() {
            "1.3.101.112" => "Ed25519".into(),
            "1.3.101.113" => "Ed448".into(),
            oid => oid.to_owned(),
        },
    }
}

/// Read the first certificate, exactly as rustls does for the server identity.
pub(crate) fn site_certificate(pem: &str) -> Result<SiteCertificate> {
    use rustls::pki_types::{CertificateDer, pem::PemObject};
    use x509_parser::{extensions::GeneralName, parse_x509_certificate};

    let der = CertificateDer::from_pem_slice(pem.as_bytes())?;
    let (_, leaf) = parse_x509_certificate(der.as_ref())
        .map_err(|_| anyhow::anyhow!("invalid leaf certificate"))?;
    let verified = webpki::EndEntityCert::try_from(&der)?;
    let dns_names: std::collections::HashSet<_> = verified.valid_dns_names().collect();
    let mut domains = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut first_dns = None;
    if let Some(san) = leaf.subject_alternative_name()? {
        for entry in &san.value.general_names {
            let host = match entry {
                GeneralName::DNSName(name) if dns_names.contains(name) => {
                    let dns = name.to_ascii_lowercase();
                    first_dns.get_or_insert_with(|| dns.clone());
                    dns
                }
                GeneralName::IPAddress(bytes) => match *bytes {
                    [a, b, c, d] => IpAddr::from([*a, *b, *c, *d]).to_string(),
                    bytes if bytes.len() == 16 => {
                        IpAddr::from(<[u8; 16]>::try_from(bytes)?).to_string()
                    }
                    _ => continue,
                },
                _ => continue,
            };
            if seen.insert(host.clone()) {
                domains.push(host);
            }
        }
    }
    let subject_cn = first_attribute(leaf.subject().iter_common_name());
    let primary_domain = first_dns
        .or_else(|| domains.first().cloned())
        .unwrap_or_else(|| subject_cn.clone());
    let other_domains = domains
        .iter()
        .filter(|name| **name != primary_domain)
        .cloned()
        .collect();
    let issuer = leaf.issuer().to_string();
    let issuer_cn = first_attribute(leaf.issuer().iter_common_name());
    let organization = first_attribute(leaf.issuer().iter_organization());
    let issuer_org = if !organization.is_empty() {
        organization
    } else if !issuer_cn.is_empty() {
        issuer_cn.clone()
    } else {
        issuer.clone()
    };
    Ok(SiteCertificate {
        primary_domain,
        domains,
        other_domains,
        subject_cn,
        subject_org: first_attribute(leaf.subject().iter_organization()),
        issuer,
        issuer_org,
        issuer_cn,
        key_algorithm: key_algorithm(leaf.public_key()),
        fingerprint: sha256_hex(der.as_ref()),
        not_before: leaf.validity().not_before.timestamp(),
        not_after: leaf.validity().not_after.timestamp(),
    })
}

impl SiteCertificate {
    pub(crate) fn is_staging(&self) -> bool {
        self.issuer.to_ascii_lowercase().contains("(staging)")
    }
}

pub(crate) struct CertificatePair {
    pub cert_pem: String,
    pub key_pem: String,
    pub leaf: SiteCertificate,
}

impl CertificatePair {
    pub fn parse(cert_pem: String, key_pem: String) -> Result<Self> {
        check_site_pair(&cert_pem, &key_pem, &[])?;
        let leaf = site_certificate(&cert_pem)?;
        Ok(Self {
            cert_pem,
            key_pem,
            leaf,
        })
    }

    pub fn ensure_current(&self) -> Result<()> {
        anyhow::ensure!(
            (self.leaf.not_before..self.leaf.not_after).contains(&Timestamp::now().as_second()),
            "certificate is not currently valid"
        );
        Ok(())
    }

    pub fn insert(
        &self,
        c: &rusqlite::Connection,
        source: &str,
        name: &str,
        description: &str,
    ) -> Result<i64> {
        let leaf = &self.leaf;
        let name = if name.is_empty() {
            &leaf.primary_domain
        } else {
            name
        };
        c.execute(
            "INSERT INTO certificates (name,source,domains_json,issuer,fingerprint,not_before,not_after,
                cert_pem,key_pem,description,created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,unixepoch())",
            rusqlite::params![name, source, serde_json::to_string(&leaf.domains)?, leaf.issuer,
                leaf.fingerprint, leaf.not_before, leaf.not_after, self.cert_pem, self.key_pem, description],
        )?;
        Ok(c.last_insert_rowid())
    }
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
    // Axum's TLS listener also requires one unambiguous private key. Do not
    // silently use the first key and keep exporting the others in privkey.pem.
    let mut keys = PrivateKeyDer::pem_slice_iter(key.as_bytes());
    let private = keys
        .next()
        .ok_or_else(|| anyhow::anyhow!("missing private key"))??;
    anyhow::ensure!(keys.next().is_none(), "multiple private keys supplied");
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

#[derive(Clone, Copy, Default, serde::Deserialize, serde::Serialize)]
pub(crate) enum KeyType {
    #[default]
    #[serde(rename = "ecdsa_p256")]
    EcdsaP256,
    #[serde(rename = "rsa_2048")]
    Rsa2048,
    #[serde(rename = "ecdsa_p384")]
    EcdsaP384,
    #[serde(rename = "rsa_3072")]
    Rsa3072,
    #[serde(rename = "rsa_4096")]
    Rsa4096,
}

impl KeyType {
    pub(crate) fn generate(self) -> Result<KeyPair> {
        use rcgen::{PKCS_RSA_SHA256, RsaKeySize};
        Ok(match self {
            Self::EcdsaP256 => KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256)?,
            Self::EcdsaP384 => KeyPair::generate_for(&rcgen::PKCS_ECDSA_P384_SHA384)?,
            Self::Rsa2048 => KeyPair::generate_rsa_for(&PKCS_RSA_SHA256, RsaKeySize::_2048)?,
            Self::Rsa3072 => KeyPair::generate_rsa_for(&PKCS_RSA_SHA256, RsaKeySize::_3072)?,
            Self::Rsa4096 => KeyPair::generate_rsa_for(&PKCS_RSA_SHA256, RsaKeySize::_4096)?,
        })
    }
}

pub(crate) fn generate_self_signed(
    hosts: Vec<String>,
    common_name: &str,
    organization: &str,
    validity_days: u32,
    algorithm: KeyType,
) -> Result<CertificatePair> {
    let mut params = CertificateParams::new(hosts)?;
    let mut dn = DistinguishedName::new();
    dn.push(DnType::CommonName, common_name);
    dn.push(DnType::OrganizationName, organization);
    params.distinguished_name = dn;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?;
    params.not_before = rcgen::date_time_ymd(1970, 1, 1) + now;
    params.not_after =
        params.not_before + std::time::Duration::from_secs(u64::from(validity_days) * 86400);
    let key_pair = algorithm.generate()?;
    let cert = params.self_signed(&key_pair)?;
    CertificatePair::parse(cert.pem(), key_pair.serialize_pem())
}

/// Keep loopback access even when no network address has been discovered yet.
fn generate_self_signed_20y(hosts: &[String]) -> Result<CertificatePair> {
    let mut names = Vec::new();
    for host in hosts
        .iter()
        .map(String::as_str)
        .chain(["localhost", "127.0.0.1"])
    {
        let host = host.trim().to_ascii_lowercase();
        if !host.is_empty() && !names.contains(&host) {
            names.push(host);
        }
    }
    generate_self_signed(
        names,
        "Armilore Panel",
        "Armilore",
        365 * 20,
        KeyType::EcdsaP256,
    )
}

#[cfg(test)]
mod website_coverage_tests {
    use super::*;

    #[test]
    fn metadata_prefers_first_dns_and_deduplicates_names_and_addresses() -> Result<()> {
        let hosts = [
            "192.0.2.1",
            "WWW.example.org",
            "www.example.org",
            "192.0.2.1",
            "other.test",
        ];
        let pair = generate_self_signed(
            hosts.map(String::from).to_vec(),
            "Origin Certificate",
            "Example, Inc.",
            365,
            KeyType::Rsa2048,
        )?;
        let leaf = pair.leaf;
        assert_eq!(leaf.primary_domain, "www.example.org");
        assert_eq!(leaf.other_domains, ["192.0.2.1", "other.test"]);
        assert_eq!(leaf.subject_cn, "Origin Certificate");
        assert_eq!(leaf.issuer_org, "Example, Inc.");
        assert_eq!(leaf.key_algorithm, "RSA 2048");
        assert_eq!(leaf.not_after - leaf.not_before, 365 * 86400);
        Ok(())
    }

    #[test]
    fn cn_fallback_does_not_grant_domain_coverage() -> Result<()> {
        let pair = generate_self_signed(
            Vec::new(),
            "test.example.org",
            "Example",
            1,
            KeyType::EcdsaP256,
        )?;
        assert_eq!(pair.leaf.primary_domain, "test.example.org");
        assert!(pair.leaf.domains.is_empty());
        assert!(
            check_site_pair(&pair.cert_pem, &pair.key_pem, &["test.example.org".into()]).is_err()
        );
        Ok(())
    }

    #[test]
    fn website_metadata_uses_leaf_sans_not_subject_or_chain_names() {
        let leaf =
            generate_self_signed_20y(&["*.example.org".into(), "2001:db8::1".into()]).unwrap();
        let other = generate_self_signed_20y(&["other.test".into()]).unwrap();
        let chain = format!("{}\n{}", leaf.cert_pem, other.cert_pem);
        let parsed = site_certificate(&chain).unwrap();
        assert_eq!(parsed.subject_cn, "Armilore Panel");
        assert_eq!(parsed.primary_domain, "*.example.org");
        assert_eq!(parsed.issuer_org, "Armilore");
        assert_eq!(parsed.key_algorithm, "ECDSA P-256");
        assert!(parsed.issuer.contains("Armilore"));
        assert_eq!(parsed.not_after, leaf.leaf.not_after);
        assert!(parsed.not_before < parsed.not_after);
        assert_eq!(
            parsed.domains,
            ["*.example.org", "2001:db8::1", "localhost", "127.0.0.1"]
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
