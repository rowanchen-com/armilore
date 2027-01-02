//! Validate imports before storing any PEM. Local reads walk pinned directory
//! descriptors and never return the source text or filesystem errors to the API.

use crate::http::error::ApiError;
use crate::tls::{CertificatePair, KeyType, generate_self_signed};
use anyhow::{Result, ensure};
use serde::Deserialize;
use std::fs::OpenOptions;
use std::io::Read;
use std::os::{
    fd::AsRawFd,
    unix::fs::{MetadataExt, OpenOptionsExt},
};
use std::path::{Component, Path, PathBuf};

const CHAIN_LIMIT: usize = 256 * 1024;
const KEY_LIMIT: usize = 64 * 1024;
const INVALID_PEM: &str = "valid PEM certificate and private key required";
const INVALID_PATH: &str = "invalid local certificate path or file";
const INVALID_OPTIONS: &str = "invalid self-signed certificate options";

#[derive(Deserialize, Default)]
#[serde(default)]
pub(super) struct Import {
    pub name: String,
    pub description: Option<String>,
    pub fingerprint: Option<String>,
    mode: Option<String>,
    cert_pem: Option<String>,
    key_pem: Option<String>,
    cert_path: Option<String>,
    key_path: Option<String>,
}

impl Import {
    pub fn has_material(&self) -> bool {
        self.mode.is_some()
            || self.cert_pem.is_some()
            || self.key_pem.is_some()
            || self.cert_path.is_some()
            || self.key_path.is_some()
    }

    pub fn parse(mut self) -> Result<CertificatePair, ApiError> {
        let local = self.mode.as_deref() == Some("local");
        let (cert, key) = if local {
            if self.cert_pem.is_some() || self.key_pem.is_some() {
                return Err(ApiError::bad_request(INVALID_PEM));
            }
            let read = |path: Option<String>, extensions: &[&str], limit| {
                read_local(path.as_deref().unwrap_or_default(), extensions, limit)
                    .map_err(|_| ApiError::bad_request(INVALID_PATH))
            };
            let cert = read(self.cert_path.take(), &["pem", "crt", "cer"], CHAIN_LIMIT)?;
            let key = read(self.key_path.take(), &["pem", "key"], KEY_LIMIT)?;
            if !only_pem(&cert, &["CERTIFICATE"], true)
                || !only_pem(
                    &key,
                    &["PRIVATE KEY", "RSA PRIVATE KEY", "EC PRIVATE KEY"],
                    false,
                )
            {
                return Err(ApiError::bad_request(INVALID_PEM));
            }
            (cert, key)
        } else {
            if self.mode.as_deref().is_some_and(|mode| mode != "pem")
                || self.cert_path.is_some()
                || self.key_path.is_some()
            {
                return Err(ApiError::bad_request(INVALID_PEM));
            }
            (
                self.cert_pem.unwrap_or_default(),
                self.key_pem.unwrap_or_default(),
            )
        };
        if cert.contains("PRIVATE KEY") {
            return Err(ApiError::bad_request(
                "private key supplied in certificate chain",
            ));
        }
        if cert.len() > CHAIN_LIMIT
            || key.len() > KEY_LIMIT
            || cert.contains('\0')
            || key.contains('\0')
        {
            return Err(ApiError::bad_request(INVALID_PEM));
        }
        let pair = CertificatePair::parse(cert.trim().into(), key.trim().into())
            .map_err(|_| ApiError::bad_request(INVALID_PEM))?;
        if pair.leaf.primary_domain.is_empty() {
            return Err(ApiError::bad_request("certificate has no DNS or IP name"));
        }
        Ok(pair)
    }
}

// PEM readers normally skip other sections and trailing text. A server file
// must not smuggle a second private key or unrelated contents into an export.
pub(super) fn only_pem(text: &str, labels: &[&str], chain: bool) -> bool {
    let mut rest = text.trim();
    loop {
        let Some((header, body)) = rest.split_once('\n') else {
            return false;
        };
        let Some(label) = header
            .trim_end()
            .strip_prefix("-----BEGIN ")
            .and_then(|s| s.strip_suffix("-----"))
            .filter(|s| labels.contains(s))
        else {
            return false;
        };
        let Some((body, tail)) = body.split_once(&format!("-----END {label}-----")) else {
            return false;
        };
        if body.trim().is_empty() || body.contains("-----") {
            return false;
        }
        rest = tail.trim_start();
        if rest.is_empty() || !chain {
            return rest.is_empty();
        }
    }
}

fn read_local(raw: &str, extensions: &[&str], limit: usize) -> Result<String> {
    let path = Path::new(raw.trim());
    ensure!(
        path.is_absolute()
            && !raw.chars().any(char::is_control)
            && !["/proc", "/sys", "/dev"]
                .iter()
                .any(|base| path.starts_with(base))
            && path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| extensions
                    .iter()
                    .any(|allowed| e.eq_ignore_ascii_case(allowed))),
        INVALID_PATH
    );
    let mut directories = OpenOptions::new();
    directories
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY);
    let mut dir = directories.open("/")?;
    let mut components = path.components().skip(1).peekable();
    while let Some(component) = components.next() {
        let Component::Normal(name) = component else {
            anyhow::bail!(INVALID_PATH)
        };
        let next = PathBuf::from(format!("/proc/self/fd/{}", dir.as_raw_fd())).join(name);
        if components.peek().is_some() {
            dir = directories.open(next)?;
            continue;
        }
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(next)?;
        let meta = file.metadata()?;
        ensure!(
            meta.is_file() && meta.nlink() == 1 && meta.len() <= limit as u64,
            INVALID_PATH
        );
        let mut contents = String::new();
        (&file)
            .take((limit + 1) as u64)
            .read_to_string(&mut contents)?;
        ensure!(
            contents.len() as u64 == meta.len()
                && crate::ops::metadata_unchanged(&meta, &file.metadata()?)?
                && contents.trim_start().starts_with("-----BEGIN "),
            INVALID_PATH
        );
        return Ok(contents);
    }
    anyhow::bail!(INVALID_PATH)
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Domains {
    Text(String),
    List(Vec<String>),
}

#[derive(Deserialize)]
pub(super) struct SelfSigned {
    domains: Domains,
    pub ca_id: Option<i64>,
    organization: Option<String>,
    validity_days: Option<u32>,
    #[serde(default)]
    key_type: KeyType,
    pub description: Option<String>,
    pub fingerprint: Option<String>,
}

impl SelfSigned {
    pub fn generate(self, state: &crate::state::AppState) -> Result<CertificatePair, ApiError> {
        let days = self.validity_days.unwrap_or(3650);
        let org = self
            .organization
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Armilore");
        if !(1..=36500).contains(&days)
            || org.chars().count() > 64
            || org.chars().any(char::is_control)
        {
            return Err(ApiError::bad_request(INVALID_OPTIONS));
        }
        let fields = match self.domains {
            Domains::Text(raw) => vec![raw],
            Domains::List(fields) => fields,
        };
        let mut names = Vec::new();
        for field in fields
            .iter()
            .flat_map(|value| value.split([',', '\n', '\r']))
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let domain = crate::sites::nginx::normalize_site_domain(field)
                .map_err(|_| ApiError::bad_request(INVALID_OPTIONS))?;
            if domain.ends_with(".*") {
                return Err(ApiError::bad_request(INVALID_OPTIONS));
            }
            let name = domain.trim_matches(['[', ']']).to_owned();
            if !names.contains(&name) {
                names.push(name);
            }
            if names.len() > 100 {
                return Err(ApiError::bad_request(INVALID_OPTIONS));
            }
        }
        let common_name = names
            .first()
            .ok_or_else(|| ApiError::bad_request(INVALID_OPTIONS))?
            .chars()
            .take(64)
            .collect::<String>();
        let pair = if let Some(id) = self.ca_id {
            crate::tls::ca::sign(state, id, names.clone(), org, days, self.key_type)
        } else {
            generate_self_signed(names.clone(), &common_name, org, days, self.key_type)
        }
        .map_err(|_| ApiError::bad_request(INVALID_OPTIONS))?;
        crate::tls::check_site_pair(&pair.cert_pem, &pair.key_pem, &names)
            .map_err(|_| ApiError::bad_request(INVALID_OPTIONS))?;
        Ok(pair)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_file_cannot_export_other_pem_sections_or_unrelated_text() {
        let part = "-----BEGIN PRIVATE KEY-----\r\nYQ==\r\n-----END PRIVATE KEY-----\r\n";
        assert!(only_pem(part, &["PRIVATE KEY"], false));
        assert!(!only_pem(&part.repeat(2), &["PRIVATE KEY"], false));
        assert!(!only_pem(
            &format!("{part}unrelated"),
            &["PRIVATE KEY"],
            false
        ));
        let chain = part.replace("PRIVATE KEY", "CERTIFICATE").repeat(2);
        assert!(only_pem(&chain, &["CERTIFICATE"], true));
        assert!(!only_pem(&format!("{chain}{part}"), &["CERTIFICATE"], true));
    }
}
