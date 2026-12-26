//! Per-node mTLS PKI generator using `rcgen`: issues a dedicated CA certificate, an
//! agent server certificate (bound to the node's IP/hostname SAN with ServerAuth EKU),
//! and a Master client certificate (ClientAuth EKU).

use anyhow::Result;
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa,
    Issuer, KeyPair, KeyUsagePurpose, SanType,
};
use std::net::IpAddr;
use std::str::FromStr;

#[derive(Debug, Clone)]
pub struct NodeMtlsBundle {
    pub ca_pem: String,
    pub server_cert_pem: String,
    pub server_key_pem: String,
    pub client_cert_pem: String,
    pub client_key_pem: String,
}

pub fn generate_node_mtls_bundle(node_name: &str, host: &str) -> Result<NodeMtlsBundle> {
    // 1. Dedicated Root CA for this node channel
    let mut ca_params = CertificateParams::default();
    ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    ca_params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    let mut ca_dn = DistinguishedName::new();
    ca_dn.push(
        DnType::CommonName,
        format!("Armilore Agent CA ({node_name})"),
    );
    ca_params.distinguished_name = ca_dn;
    let ca_key = KeyPair::generate()?;
    let ca_cert = ca_params.self_signed(&ca_key)?;
    let ca_issuer = Issuer::new(ca_params, &ca_key);

    // 2. Agent Server Certificate (ServerAuth)
    let mut srv_params = CertificateParams::default();
    let mut srv_dn = DistinguishedName::new();
    srv_dn.push(DnType::CommonName, host);
    srv_params.distinguished_name = srv_dn;
    srv_params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    srv_params.key_usages = vec![
        KeyUsagePurpose::DigitalSignature,
        KeyUsagePurpose::KeyEncipherment,
    ];
    let mut sans = Vec::new();
    if let Ok(ip) = IpAddr::from_str(host.trim()) {
        sans.push(SanType::IpAddress(ip));
    } else if let Ok(dns) = host.trim().try_into() {
        sans.push(SanType::DnsName(dns));
    }
    if let Ok(lo) = IpAddr::from_str("127.0.0.1")
        && !sans
            .iter()
            .any(|s| matches!(s, SanType::IpAddress(a) if *a == lo))
    {
        sans.push(SanType::IpAddress(lo));
    }
    srv_params.subject_alt_names = sans;
    let srv_key = KeyPair::generate()?;
    let srv_cert = srv_params.signed_by(&srv_key, &ca_issuer)?;

    // 3. Master Client Certificate (ClientAuth)
    let mut cli_params = CertificateParams::default();
    let mut cli_dn = DistinguishedName::new();
    cli_dn.push(DnType::CommonName, format!("armilore-master-{node_name}"));
    cli_params.distinguished_name = cli_dn;
    cli_params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ClientAuth];
    cli_params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    let cli_key = KeyPair::generate()?;
    let cli_cert = cli_params.signed_by(&cli_key, &ca_issuer)?;

    Ok(NodeMtlsBundle {
        ca_pem: ca_cert.pem(),
        server_cert_pem: srv_cert.pem(),
        server_key_pem: srv_key.serialize_pem(),
        client_cert_pem: cli_cert.pem(),
        client_key_pem: cli_key.serialize_pem(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_ca_server_and_client_pems() {
        let b = generate_node_mtls_bundle("sg-01", "127.0.0.1").unwrap();
        assert!(b.ca_pem.contains("BEGIN CERTIFICATE"));
        assert!(b.server_cert_pem.contains("BEGIN CERTIFICATE"));
        assert!(b.client_cert_pem.contains("BEGIN CERTIFICATE"));
        assert!(b.server_key_pem.contains("PRIVATE KEY"));
        assert!(b.client_key_pem.contains("PRIVATE KEY"));
    }
}
