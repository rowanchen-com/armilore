//! An HTTP schedule is an ordered list. Only its method/host summary is public
//! to the schedule list. URLs, headers and bodies stay in the encrypted payload.
mod run;
pub(super) use run::execute;

use crate::{config::Layout, credentials::Store};
use anyhow::{Context, Result, ensure};
use hyper::header::{HeaderName, HeaderValue};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use url::Url;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Header {
    name: String,
    value: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Call {
    method: String,
    url: String,
    #[serde(default)]
    headers: Vec<Header>,
    #[serde(default)]
    body: String,
    #[serde(default)]
    expect: String,
    #[serde(default)]
    follow: bool,
    timeout: u64,
    #[serde(default)]
    retries: u8,
}

impl Call {
    fn read_only(&self) -> bool {
        matches!(self.method.as_str(), "GET" | "HEAD")
    }

    fn endpoint(&self) -> Result<Url> {
        crate::http_client::public_endpoint(&self.url)
    }

    fn label(&self) -> Result<String> {
        Ok(format!(
            "{} {}",
            self.method,
            self.endpoint()?.origin().ascii_serialization()
        ))
    }

    fn validate(&self) -> Result<String> {
        ensure!(
            self.read_only() || matches!(self.method.as_str(), "POST" | "PUT" | "PATCH" | "DELETE"),
            "unsupported request method"
        );
        let label = self.label()?;
        ensure!(
            (2..=180).contains(&self.timeout) && self.retries <= 3,
            "timeout must be 2–180 seconds and retries 0–3"
        );
        ensure!(
            (self.retries == 0 && !self.follow) || self.read_only(),
            "only GET and HEAD may retry or follow redirects"
        );
        ensure!(
            self.body.len() <= 65536 && (!self.read_only() || self.body.is_empty()),
            "invalid body size or method"
        );
        ensure!(self.headers.len() <= 24, "at most 24 headers");
        ensure!(
            self.expect.len() <= 1024
                && !self.expect.chars().any(char::is_control)
                && (self.method != "HEAD" || self.expect.is_empty()),
            "invalid response match"
        );
        let mut seen = HashSet::new();
        for header in &self.headers {
            let name = HeaderName::from_bytes(header.name.as_bytes())
                .context("invalid HTTP header name")?;
            let key = name.as_str();
            ensure!(
                header.name.len() <= 128
                    && header.value.len() <= 8192
                    && !header.value.chars().any(char::is_control)
                    && HeaderValue::from_str(&header.value).is_ok(),
                "invalid HTTP header"
            );
            ensure!(
                !matches!(
                    key,
                    "host"
                        | "content-length"
                        | "transfer-encoding"
                        | "connection"
                        | "upgrade"
                        | "trailer"
                        | "te"
                        | "expect"
                        | "keep-alive"
                        | "forwarded"
                ) && !key.starts_with("proxy-")
                    && !key.starts_with("x-forwarded-"),
                "reserved HTTP header"
            );
            ensure!(
                self.url.starts_with("https://")
                    || matches!(
                        key,
                        "user-agent" | "accept" | "accept-language" | "content-type"
                    ),
                "custom headers require HTTPS"
            );
            if key == "content-type" && !self.body.is_empty() {
                let media = header
                    .value
                    .split(';')
                    .next()
                    .unwrap_or_default()
                    .trim()
                    .to_ascii_lowercase();
                if media == "application/json" || media.ends_with("+json") {
                    serde_json::from_str::<serde_json::Value>(&self.body)
                        .context("invalid JSON body")?;
                }
            }
            ensure!(
                self.expect.is_empty()
                    || key != "accept-encoding"
                    || header.value.eq_ignore_ascii_case("identity"),
                "response matching requires uncompressed content"
            );
            ensure!(seen.insert(name), "duplicate HTTP header");
        }
        Ok(label)
    }
}

pub(crate) fn summary(calls: &[Call]) -> Result<String> {
    ensure!((1..=16).contains(&calls.len()), "choose 1–16 requests");
    let mut labels = Vec::with_capacity(calls.len());
    for (idx, call) in calls.iter().enumerate() {
        labels.push(
            call.validate()
                .map_err(|e| anyhow::anyhow!("HTTP #{}: {e}", idx + 1))?,
        );
    }
    ensure!(
        serde_json::to_vec(calls)?.len() <= 256 * 1024,
        "HTTP plan exceeds 256 KiB"
    );
    Ok(labels.join(", "))
}

pub(crate) fn save(
    conn: &Connection,
    layout: &Layout,
    id: i64,
    calls: Option<&[Call]>,
) -> Result<()> {
    if let Some(calls) = calls {
        let payload = Store::Schedule.seal(layout, id, "http", &serde_json::to_string(calls)?)?;
        conn.execute(
            "INSERT INTO schedule_http_requests(schedule_id,payload) VALUES(?1,?2)
             ON CONFLICT(schedule_id) DO UPDATE SET payload=excluded.payload",
            params![id, payload],
        )?;
    } else {
        conn.execute(
            "DELETE FROM schedule_http_requests WHERE schedule_id=?1",
            [id],
        )?;
    }
    Ok(())
}

pub(crate) fn payload(conn: &Connection, id: i64, revision: i64) -> Result<String> {
    conn.query_row(
        "SELECT h.payload FROM schedule_http_requests h JOIN schedules s ON s.id=h.schedule_id
          WHERE s.id=?1 AND s.action='http' AND s.revision=?2",
        params![id, revision],
        |r| r.get::<_, String>(0),
    )
    .optional()?
    .context("HTTP schedule changed or was removed; reload the list")
}

pub(crate) fn open(layout: &Layout, id: i64, encrypted: &str) -> Result<Vec<Call>> {
    let json = Store::Schedule
        .open(layout, id, "http", encrypted)
        .context(
            "could not open HTTP schedule; restore the schedule key or replace the requests",
        )?;
    let calls: Vec<Call> = serde_json::from_str(&json).context("invalid stored HTTP schedule")?;
    summary(&calls)?;
    Ok(calls)
}
