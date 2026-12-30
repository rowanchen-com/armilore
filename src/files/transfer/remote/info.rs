//! An explicit, read-only probe. The suggested name is never used to write a file
//! until the user submits the download. The GET must recheck all response headers.
use super::{network_error, safe_name};
use crate::http_client::{self, DownloadRequest};
use hyper::header::{self, HeaderMap};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;

#[derive(Deserialize)]
pub(crate) struct InfoRequest {
    url: String,
}

impl InfoRequest {
    pub(crate) async fn inspect(self) -> Value {
        let Ok(url) = http_client::public_endpoint(self.url.trim()) else {
            return json!({"reason":"invalid"});
        };
        let request = http_client::public_download(&url, DownloadRequest::Head);
        let response = match tokio::time::timeout(Duration::from_secs(12), request).await {
            Ok(Ok((_, response))) => response,
            Ok(Err(error)) => return json!({"reason":network_error(error).label()}),
            Err(_) => return json!({"reason":"timeout"}),
        };
        if response.status() != hyper::StatusCode::OK {
            return json!({"reason":"http", "code": response.status().as_u16()});
        }
        let headers = response.headers();
        if headers.contains_key(header::CONTENT_RANGE)
            || headers
                .get(header::CONTENT_ENCODING)
                .is_some_and(|v| !v.as_bytes().eq_ignore_ascii_case(b"identity"))
        {
            return json!({"reason":"protocol"});
        }
        let size = headers
            .get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok()?.parse::<u64>().ok());
        json!({"size":size, "filename":disposition_name(headers)})
    }
}

// Quoted parameters may contain semicolons. Prefer UTF-8 filename* over the
// plain filename. Ignore ambiguous headers and never accept a path component.
fn disposition_name(headers: &HeaderMap) -> Option<String> {
    let disposition = headers.get_all(header::CONTENT_DISPOSITION);
    let mut values = disposition.iter();
    let header = std::str::from_utf8(values.next()?.as_bytes()).ok()?;
    if values.next().is_some() || header.len() > 4096 {
        return None;
    }
    let (_, mut rest) = header.split_once(';')?;
    let mut plain = None;
    let mut extended = None;
    while !rest.trim().is_empty() {
        let (key, tail) = rest.split_once('=')?;
        let key = key.trim();
        if key.is_empty() || key.contains([';', ',']) {
            return None;
        }
        let tail = tail.trim_start();
        let value = if let Some(quoted) = tail.strip_prefix('"') {
            let mut text = String::new();
            let mut chars = quoted.chars();
            loop {
                match chars.next()? {
                    '"' => break,
                    '\\' => match chars.next()? {
                        '"' => text.push('"'),
                        _ => return None,
                    },
                    c => text.push(c),
                }
            }
            let end = chars.as_str().trim_start();
            rest = if end.is_empty() {
                ""
            } else {
                end.strip_prefix(';')?
            };
            text
        } else {
            let (text, end) = tail.split_once(';').unwrap_or((tail, ""));
            if text.contains([',', '"']) {
                return None;
            }
            rest = end;
            text.trim().to_owned()
        };
        if key.eq_ignore_ascii_case("filename") {
            if plain.replace(value).is_some() {
                return None;
            }
        } else if key.eq_ignore_ascii_case("filename*") && extended.replace(value).is_some() {
            return None;
        }
    }
    if let Some(name) = extended {
        let (charset, tail) = name.split_once('\'')?;
        let (_, encoded) = tail.split_once('\'')?;
        if charset.eq_ignore_ascii_case("utf-8") {
            let decoded = percent_encoding::percent_decode_str(encoded)
                .decode_utf8()
                .ok()?;
            return safe_name(&decoded);
        }
    }
    safe_name(plain.as_deref()?)
}
