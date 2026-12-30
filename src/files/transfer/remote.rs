//! URL downloads run independently of the submitting browser. URLs may contain
//! signed queries. Only explicitly opted-in tasks keep a sealed restart checkpoint.
mod info;
mod recovery;
mod stream;
use super::output::{Failure, Job, Source};
use crate::{http_client, state::AppState};
use anyhow::{Context, Result, ensure};
pub(crate) use info::InfoRequest;
pub(super) use recovery::Journal;
pub(crate) use recovery::resume_interrupted;
use serde::Deserialize;

pub(super) use stream::receive;

// Never surface the source URL, redirect target or signed parameters in errors.
fn network_error(err: anyhow::Error) -> Failure {
    match err.downcast_ref::<http_client::Failure>() {
        Some(http_client::Failure::Blocked(_)) => Failure::Blocked,
        Some(http_client::Failure::Tls(_)) => Failure::Certificate,
        _ if err.is::<http_client::RejectedRedirect>() => Failure::Protocol,
        _ => Failure::Network,
    }
}

fn url_name(url: &url::Url) -> Option<String> {
    let part = url.path_segments()?.next_back()?;
    let decoded = percent_encoding::percent_decode_str(part)
        .decode_utf8()
        .ok()?;
    safe_name(&decoded)
}

fn safe_name(raw: &str) -> Option<String> {
    let name = raw.trim();
    crate::files::validate_filename(name).ok()?;
    // Disallow invisible direction changes in names supplied by another host.
    if raw
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
    {
        return None;
    }
    Some(name.to_owned())
}

#[derive(Deserialize)]
pub(crate) struct Request {
    dir: String,
    url: String,
    #[serde(default)]
    filename: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    resume_on_restart: bool,
}

impl Request {
    pub(crate) fn prepare(self, state: &AppState) -> Result<Job> {
        let url = http_client::public_endpoint(self.url.trim()).context("invalid download URL")?;
        let expected = self.sha256.trim().to_ascii_lowercase();
        ensure!(
            expected.is_empty()
                || (expected.len() == 64 && expected.bytes().all(|b| b.is_ascii_hexdigit())),
            "invalid SHA-256"
        );
        let name = if self.filename.trim().is_empty() {
            url_name(&url).unwrap_or_else(|| "download.bin".into())
        } else {
            safe_name(&self.filename).context("invalid filename")?
        };
        Job::new(
            state,
            self.dir,
            name,
            Source::Download {
                url,
                persistent: self.resume_on_restart,
            },
            expected,
        )
    }
}
