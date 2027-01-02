//! Keep private material in memory and require an audited administrator export.

use crate::http::error::{ApiError, ApiResult};
use crate::http::extract::{AdminSession, client_ip};
use crate::state::AppState;
use crate::tls::site_certificate;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, header};
use axum::response::IntoResponse;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use std::io::{Cursor, Write};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Part {
    Cert,
    Key,
}

#[derive(Deserialize)]
pub(super) struct Download {
    part: Option<Part>,
}

fn archive(cert: &str, key: &str) -> anyhow::Result<Vec<u8>> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .unix_permissions(0o600);
    for (name, data) in [("fullchain.pem", cert), ("privkey.pem", key)] {
        zip.start_file(name, options)?;
        zip.write_all(data.as_bytes())?;
    }
    Ok(zip.finish()?.into_inner())
}

fn filename(domain: &str) -> String {
    let sanitized = domain
        .chars()
        .take(200)
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect::<String>();
    let safe = sanitized.trim_matches('.');
    if safe.is_empty() {
        "certificate.zip".into()
    } else {
        format!("{safe}.zip")
    }
}

pub(super) async fn download(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    Query(query): Query<Download>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
) -> ApiResult {
    let (cert, key): (String, String) = state
        .db
        .with_conn(|c| {
            Ok(c.query_row(
                "SELECT cert_pem,key_pem FROM certificates WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
        })?
        .ok_or_else(|| ApiError::not_found("certificate not found"))?;
    let (name, kind, data) = match query.part {
        Some(Part::Cert) => (
            "fullchain.pem".to_owned(),
            "application/x-pem-file",
            cert.into_bytes(),
        ),
        Some(Part::Key) => (
            "privkey.pem".to_owned(),
            "application/x-pem-file",
            key.into_bytes(),
        ),
        None => {
            let domain = site_certificate(&cert)
                .map(|leaf| leaf.primary_domain)
                .unwrap_or_default();
            (filename(&domain), "application/zip", archive(&cert, &key)?)
        }
    };
    state.db.try_log_operation(
        "certificate",
        "download",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    )?;
    let disposition = format!("attachment; filename=\"{name}\"");
    Ok((
        [
            (header::CONTENT_TYPE, kind),
            (header::CONTENT_DISPOSITION, disposition.as_str()),
            (header::CACHE_CONTROL, "no-store"),
        ],
        data,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn export_keeps_the_chain_and_key_in_separate_entries() -> anyhow::Result<()> {
        let bytes = archive("leaf\nintermediate\n", "secret\n")?;
        let mut reader = zip::ZipArchive::new(Cursor::new(bytes))?;
        assert_eq!(reader.len(), 2);
        for (name, expected) in [
            ("fullchain.pem", "leaf\nintermediate\n"),
            ("privkey.pem", "secret\n"),
        ] {
            let mut item = reader.by_name(name)?;
            let mut text = String::new();
            item.read_to_string(&mut text)?;
            assert_eq!(text, expected);
        }
        assert_eq!(filename("*.example.org"), "_.example.org.zip");
        Ok(())
    }
}
