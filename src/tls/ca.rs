//! Root keys never leave the panel. Keep them sealed separately from leaf keys.
use super::{CertificatePair, KeyType, first_attribute, key_algorithm};
use crate::{auth::sha256_hex, credentials::Store, state::AppState};
use anyhow::{Result, ensure};
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa,
    Issuer, KeyPair, KeyUsagePurpose, PublicKeyData,
};
use rusqlite::params;
use rustls::pki_types::{CertificateDer, pem::PemObject};
use serde::Deserialize;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Request {
    pub name: String,
    common_name: String,
    organization: String,
    org_unit: String,
    country: String,
    province: String,
    city: String,
    key_type: KeyType,
    validity_days: Option<u32>,
    pub cert_pem: String,
    pub key_pem: String,
}

fn validity(params: &mut CertificateParams, days: u32) -> Result<()> {
    ensure!((1..=36500).contains(&days), "invalid validity period");
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?;
    params.not_before = rcgen::date_time_ymd(1970, 1, 1) + now;
    params.not_after = params.not_before + std::time::Duration::from_secs(u64::from(days) * 86400);
    Ok(())
}

impl Request {
    fn generate(&self) -> Result<(String, String)> {
        let mut params = CertificateParams::default();
        let mut dn = DistinguishedName::new();
        ensure!(!self.common_name.trim().is_empty(), "missing common name");
        let country = self.country.trim().to_ascii_uppercase();
        ensure!(
            country.is_empty()
                || country.len() == 2 && country.bytes().all(|c| c.is_ascii_uppercase()),
            "invalid country code"
        );
        for (attr, value) in [
            (DnType::CommonName, &self.common_name),
            (DnType::OrganizationName, &self.organization),
            (DnType::OrganizationalUnitName, &self.org_unit),
            (DnType::CountryName, &country),
            (DnType::StateOrProvinceName, &self.province),
            (DnType::LocalityName, &self.city),
        ] {
            let value = value.trim();
            ensure!(
                value.chars().count() <= 64 && !value.chars().any(char::is_control),
                "invalid subject"
            );
            if !value.is_empty() {
                dn.push(attr, value);
            }
        }
        params.distinguished_name = dn;
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
        validity(&mut params, self.validity_days.unwrap_or(3650))?;
        let key = self.key_type.generate()?;
        Ok((params.self_signed(&key)?.pem(), key.serialize_pem()))
    }

    pub(crate) fn insert(self, state: &AppState) -> Result<i64> {
        let name = self.name.trim();
        ensure!(
            !name.is_empty() && name.chars().count() <= 100 && !name.chars().any(char::is_control),
            "invalid CA name"
        );
        let (cert, private) = if self.cert_pem.is_empty() && self.key_pem.is_empty() {
            self.generate()?
        } else {
            ensure!(
                self.cert_pem.len() <= 256 * 1024 && self.key_pem.len() <= 64 * 1024,
                "CA too large"
            );
            (self.cert_pem, self.key_pem)
        };
        let der = CertificateDer::from_pem_slice(cert.as_bytes())?;
        // Never keep unparsed input (for example an appended PEM key) in
        // the downloadable public root.
        ensure!(
            cert.trim().starts_with("-----BEGIN CERTIFICATE-----")
                && cert.trim().ends_with("-----END CERTIFICATE-----")
                && cert.matches("-----BEGIN").count() == 1
                && cert.matches("-----END").count() == 1,
            "expected one CA certificate"
        );
        let (rest, root) =
            x509_parser::parse_x509_certificate(&der).map_err(|_| anyhow::anyhow!("invalid CA"))?;
        ensure!(
            rest.is_empty()
                && root.is_ca()
                && root.validity().is_valid()
                && root
                    .key_usage()?
                    .is_none_or(|usage| usage.value.key_cert_sign()),
            "invalid CA constraints"
        );
        ensure!(
            root.issuer() == root.subject(),
            "a self-signed root CA is required"
        );
        root.verify_signature(None)?;
        let key = KeyPair::from_pem(&private)?;
        ensure!(
            key.subject_public_key_info() == root.public_key().raw,
            "CA key mismatch"
        );
        Issuer::from_ca_cert_pem(&cert, &key)?;
        let dn = root.subject();
        let fp = sha256_hex(der.as_ref());
        state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO certificate_authorities(name,common_name,organization,org_unit,country,province,city,key_algorithm,cert_pem,key_pem,fingerprint,not_before,not_after,created_at)
                VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'',?10,?11,?12,unixepoch())",
                params![
                    name,
                    first_attribute(dn.iter_common_name()),
                    first_attribute(dn.iter_organization()),
                    first_attribute(dn.iter_organizational_unit()),
                    first_attribute(dn.iter_country()),
                    first_attribute(dn.iter_state_or_province()),
                    first_attribute(dn.iter_locality()),
                    key_algorithm(root.public_key()),
                    cert,
                    fp,
                    root.validity().not_before.timestamp(),
                    root.validity().not_after.timestamp()
                ],
            )?;
            let id = tx.last_insert_rowid();
            let sealed = Store::Authority.seal(&state.layout, id, &fp, &key.serialize_pem())?;
            tx.execute("UPDATE certificate_authorities SET key_pem=?2 WHERE id=?1", params![id, sealed])?;
            tx.commit()?;
            Ok(id)
        })
    }
}

pub(crate) fn sign(
    state: &AppState,
    id: i64,
    hosts: Vec<String>,
    organization: &str,
    days: u32,
    algorithm: KeyType,
) -> Result<CertificatePair> {
    let (pem, secret, fp, expiry): (String, String, String, i64) =
        state.db.with_conn(|c| Ok(c.query_row("SELECT cert_pem,key_pem,fingerprint,not_after FROM certificate_authorities WHERE id=?1 AND not_before<=unixepoch() AND not_after>unixepoch()", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?))?;
    let issuer_key = KeyPair::from_pem(&Store::Authority.open(&state.layout, id, &fp, &secret)?)?;
    let issuer = Issuer::from_ca_cert_pem(&pem, issuer_key)?;
    let mut params = CertificateParams::new(hosts.clone())?;
    params.distinguished_name = DistinguishedName::new();
    params.distinguished_name.push(
        DnType::CommonName,
        hosts[0].chars().take(64).collect::<String>(),
    );
    params
        .distinguished_name
        .push(DnType::OrganizationName, organization);
    params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    params.use_authority_key_identifier_extension = true;
    validity(&mut params, days)?;
    // A leaf must never outlive its signing root.
    if params.not_after.unix_timestamp() > expiry {
        params.not_after =
            rcgen::date_time_ymd(1970, 1, 1) + std::time::Duration::from_secs(expiry as u64);
    }
    let key = algorithm.generate()?;
    let leaf = params.signed_by(&key, &issuer)?;
    let pair = CertificatePair::parse(
        format!("{}\n{}\n", leaf.pem().trim(), pem.trim()),
        key.serialize_pem(),
    )?;
    pair.ensure_current()?;
    Ok(pair)
}
