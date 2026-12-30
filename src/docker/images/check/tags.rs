//! Discover stable, same-major Docker Hub tags. Never send a private
//! registry reference or Docker credentials to the public tag service.
use crate::http_client::{HttpRequest, send};
use crate::ops::uri::component as encode;
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;

#[derive(PartialEq, Eq)]
struct Version<'a> {
    parts: [u64; 3],
    precision: usize,
    prefix: bool,
    suffix: &'a str,
}

fn version(tag: &str) -> Option<Version<'_>> {
    let prefix = tag.starts_with('v');
    let tag = tag.strip_prefix('v').unwrap_or(tag);
    let (number, suffix) = tag.split_at(tag.find('-').unwrap_or(tag.len()));
    if !suffix.is_empty() {
        if !suffix.as_bytes().get(1)?.is_ascii_alphabetic() {
            return None;
        }
        for word in suffix.split(['-', '.', '_']) {
            let label = word.trim_end_matches(|c: char| c.is_ascii_digit());
            if matches!(
                label.to_ascii_lowercase().as_str(),
                "alpha"
                    | "beta"
                    | "rc"
                    | "dev"
                    | "nightly"
                    | "edge"
                    | "test"
                    | "unstable"
                    | "preview"
                    | "snapshot"
                    | "canary"
            ) {
                return None;
            }
        }
    }
    let mut parts = [0; 3];
    let mut precision = 0;
    for (index, item) in number.split('.').enumerate() {
        if !item.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *parts.get_mut(index)? = item.parse().ok()?;
        precision += 1;
    }
    (precision >= 2).then_some(Version {
        parts,
        precision,
        prefix,
        suffix,
    })
}

fn hub_repository(name: &str) -> Option<String> {
    let path = match name.split_once('/') {
        Some(("docker.io" | "index.docker.io" | "registry-1.docker.io", path)) => path,
        Some((host, _)) if host.contains(['.', ':']) || host == "localhost" => return None,
        _ => name,
    };
    if path.len() > 255
        || path.split('/').any(|s| {
            s.is_empty()
                || !s.as_bytes()[0].is_ascii_alphanumeric()
                || !s
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"-_.".contains(&c))
        })
    {
        return None;
    }
    Some(if path.contains('/') {
        path.to_owned()
    } else {
        format!("library/{path}")
    })
}

pub(super) struct Search<'a> {
    repository: String,
    base: Version<'a>,
}

impl<'a> Search<'a> {
    pub fn new(name: &str, tag: &'a str) -> Option<Self> {
        Some(Self {
            repository: hub_repository(name)?,
            base: version(tag)?,
        })
    }

    fn newer(&self, value: &str) -> Option<[u64; 3]> {
        let candidate = version(value)?;
        (candidate.parts[0] == self.base.parts[0]
            && candidate.parts > self.base.parts
            && candidate.prefix == self.base.prefix
            && candidate.precision == self.base.precision
            && candidate.suffix == self.base.suffix)
            .then_some(candidate.parts)
    }

    pub async fn latest(&self) -> Result<Option<String>> {
        let repo = &self.repository;
        let scope = encode(&format!("repository:{repo}:pull"));
        let auth = get(
            format!("https://auth.docker.io/token?service=registry.docker.io&scope={scope}"),
            None,
        )
        .await?;
        let token = auth.0["token"]
            .as_str()
            .context("Docker Hub authentication unavailable")?;
        let mut last = String::new();
        let mut best: Option<([u64; 3], String)> = None;
        for _ in 0..12 {
            let cursor = if last.is_empty() {
                String::new()
            } else {
                format!("&last={}", encode(&last))
            };
            let (result, more) = get(
                format!("https://registry-1.docker.io/v2/{repo}/tags/list?n=1000{cursor}"),
                Some(token),
            )
            .await?;
            let tags = result["tags"]
                .as_array()
                .context("invalid Docker Hub tag list")?;
            for tag in tags.iter().filter_map(Value::as_str) {
                if let Some(parts) = self.newer(tag)
                    && best.as_ref().is_none_or(|(current, _)| parts > *current)
                {
                    best = Some((parts, tag.to_owned()));
                }
            }
            if !more {
                return Ok(best.map(|(_, tag)| tag));
            }
            let next = tags
                .last()
                .and_then(Value::as_str)
                .context("missing Docker Hub tag cursor")?;
            ensure!(
                last != next && next.len() <= 128,
                "invalid Docker Hub tag cursor"
            );
            last = next.to_owned();
        }
        bail!("Docker Hub tag list incomplete")
    }
}

async fn get(url: String, token: Option<&str>) -> Result<(Value, bool)> {
    let mut request = HttpRequest::new("GET", url);
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    request.timeout_secs = 5;
    request.block_private_ips = true;
    request.max_response_bytes = 1024 * 1024;
    let response = send(&request).await?;
    ensure!(response.status == 200, "Docker Hub tags unavailable");
    // Only use the link to tell if more pages exist. Build all requests locally.
    Ok((
        serde_json::from_slice(&response.body)?,
        response.header("link").is_some(),
    ))
}
