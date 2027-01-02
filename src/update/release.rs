//! Resolve the exact Linux artifact reviewed by the administrator, including
//! refreshes of a release whose version and tag did not change.
use crate::config::{BUILD_CHANNEL, BUILD_ID, VERSION};
use crate::http_client::{self, HttpRequest};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

const REPOSITORY: &str = "armilore/armilore";
const ASSETS: [&str; 4] = [
    "armilore-linux-amd64",
    "armilore-linux-arm64",
    "install.sh",
    "SHA256SUMS.txt",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Target {
    pub latest: String,
    pub build_id: String,
    pub commit: String,
    pub sha256: String,
    #[serde(default)]
    pub size: u64,
}

impl Target {
    pub(super) fn url(&self) -> Result<String> {
        Ok(format!(
            "https://github.com/{REPOSITORY}/releases/download/v{}/{}",
            self.latest,
            binary_name()?
        ))
    }
}

fn binary_name() -> Result<&'static str> {
    match std::env::consts::ARCH {
        "x86_64" => Ok("armilore-linux-amd64"),
        "aarch64" => Ok("armilore-linux-arm64"),
        _ => anyhow::bail!("unsupported update architecture"),
    }
}

#[derive(Clone, Deserialize, Serialize)]
struct Asset {
    name: String,
    size: u64,
    digest: Option<String>,
    #[serde(skip_serializing)]
    state: String,
}

#[derive(Deserialize)]
struct Published {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    body: Option<String>,
    published_at: Option<String>,
    assets: Vec<Asset>,
}

#[derive(Clone, Serialize)]
pub struct Release {
    checked_at: i64,
    latest: String,
    build_id: Option<String>,
    commit: Option<String>,
    published_at: Option<String>,
    notes: String,
    assets: Vec<Asset>,
    has_update: bool,
    pub target: Option<Target>,
}

fn version(s: &str) -> Option<[u64; 3]> {
    let mut parts = s.split('.').map(|p| {
        if p.is_empty() || !p.bytes().all(|c| c.is_ascii_digit()) {
            return None;
        }
        p.parse::<u64>().ok()
    });
    let numbers = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(numbers)
}

fn marker(body: &str, tag: &str) -> Option<(u64, String)> {
    body.lines().find_map(|line| {
        let mut fields = line
            .trim()
            .strip_prefix("<!-- armilore-build ")?
            .strip_suffix(" -->")?
            .split_whitespace();
        let name = fields.next()?;
        let run = fields.next()?.parse::<u64>().ok()?;
        let sha = fields.next()?;
        (name == tag
            && run > 0
            && fields.next().is_none()
            && sha.len() == 40
            && sha.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| (run, sha.to_owned()))
    })
}

struct CacheEntry {
    proxy: String,
    fetched_at: Instant,
    result: Result<Release, String>,
}

const CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const RETRY_COOLDOWN: Duration = Duration::from_secs(90);
static RELEASE_CACHE: Mutex<Option<CacheEntry>> = Mutex::const_new(None);

pub enum Lookup {
    Cached,
    Refresh,
    Revalidate,
}

pub async fn latest(lookup: Lookup, proxy: String) -> Result<Release> {
    ensure!(
        BUILD_CHANNEL == "stable",
        "No release channel for local builds"
    );
    // Hold the lock through the bounded request so queued checks share both
    // successes and failures. An installation must verify the reviewed target
    // against GitHub again, even during the normal metadata cache lifetime.
    let mut cache = RELEASE_CACHE.lock().await;
    if let Some(entry) = cache.as_ref().filter(|entry| entry.proxy == proxy) {
        let ttl = match (&entry.result, lookup) {
            (Ok(_), Lookup::Revalidate) => Duration::ZERO,
            (Ok(_), Lookup::Cached) => CACHE_TTL,
            _ => RETRY_COOLDOWN,
        };
        if entry.fetched_at.elapsed() < ttl {
            return entry.result.clone().map_err(anyhow::Error::msg);
        }
    }
    let result = fetch_latest(&proxy).await;
    *cache = Some(CacheEntry {
        proxy,
        fetched_at: Instant::now(),
        result: result.as_ref().cloned().map_err(ToString::to_string),
    });
    result
}

async fn fetch_latest(proxy: &str) -> Result<Release> {
    let url = format!("https://api.github.com/repos/{REPOSITORY}/releases/latest");
    let bytes = if proxy.is_empty() {
        let mut request = HttpRequest::new("GET", url);
        request.block_private_ips = true;
        request.max_response_bytes = 256 * 1024;
        request.timeout_secs = 5;
        let response = tokio::time::timeout(Duration::from_secs(8), http_client::send(&request))
            .await
            .context("Release check timed out")??;
        ensure!(response.status == 200, "Release metadata is unavailable");
        response.body
    } else {
        // Fixed HTTPS origin, no redirects or curlrc. Bound the reader even
        // on older curl releases which only enforce a declared Content-Length.
        use std::process::Stdio;
        use tokio::io::AsyncReadExt;
        tokio::time::timeout(Duration::from_secs(8), async {
            let mut child = tokio::process::Command::new("curl")
                .args([
                    "--disable",
                    "--proto",
                    "=https",
                    "--proxy",
                    proxy,
                    "--noproxy",
                    "",
                    "--fail",
                    "--silent",
                    "--max-filesize",
                    "262144",
                    "--max-time",
                    "6",
                    "--write-out",
                    "%{response_code}",
                    &url,
                ])
                .kill_on_drop(true)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()?;
            let mut bytes = Vec::new();
            child
                .stdout
                .take()
                .context("missing proxy output")?
                .take(262148)
                .read_to_end(&mut bytes)
                .await?;
            ensure!(
                bytes.len() <= 262147 && child.wait().await?.success() && bytes.ends_with(b"200"),
                "Release metadata is unavailable"
            );
            bytes.truncate(bytes.len() - 3);
            Ok::<_, anyhow::Error>(bytes)
        })
        .await
        .context("Release check timed out")??
    };
    let release: Published =
        serde_json::from_slice(&bytes).context("Release metadata is unavailable")?;
    ensure!(
        !release.draft && !release.prerelease,
        "not a stable release"
    );
    let tag = release
        .tag_name
        .strip_prefix('v')
        .context("missing release version")?;
    let available = version(tag).context("invalid release version")?;
    let installed = version(VERSION).context("invalid installed version")?;
    let body = release.body.as_deref().unwrap_or_default();
    let build = marker(body, tag);
    let build_id = build.as_ref().map(|(run, _)| run.to_string());
    let commit = build.as_ref().map(|(_, sha)| sha.clone());
    let newer_build = BUILD_ID
        .and_then(|id| id.parse::<u64>().ok())
        .zip(build.as_ref())
        .is_some_and(|(current, (run, _))| *run > current);
    let has_update = available > installed || (available == installed && newer_build);
    let notes = body
        .lines()
        .take_while(|line| line.trim() != "<!-- armilore-downloads -->")
        .filter(|line| {
            !line.trim().starts_with("<!-- armilore-build ")
                && !line.starts_with("Linux amd64 / arm64 · [Build #")
        })
        .collect::<Vec<_>>()
        .join("\n");
    let assets: Vec<_> = release
        .assets
        .into_iter()
        .filter(|asset| {
            ASSETS.contains(&asset.name.as_str()) && asset.state == "uploaded" && asset.size > 0
        })
        .collect();
    // Never offer a partial asset set during a same-tag refresh. The digest is
    // taken from GitHub, even when the binary itself comes through a mirror.
    ensure!(
        ASSETS
            .iter()
            .all(|name| assets.iter().any(|a| a.name == *name)),
        "release upload is incomplete"
    );
    let target = if has_update {
        let binary = binary_name()?;
        let asset = assets
            .iter()
            .find(|a| a.name == binary)
            .context("missing release binary")?;
        let sha256 = asset
            .digest
            .as_deref()
            .and_then(|d| d.strip_prefix("sha256:"))
            .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .context("missing release binary digest")?;
        let (run, sha) = build.context("missing release build identity")?;
        Some(Target {
            latest: tag.to_owned(),
            build_id: run.to_string(),
            commit: sha,
            sha256: sha256.to_owned(),
            size: asset.size,
        })
    } else {
        None
    };
    Ok(Release {
        checked_at: jiff::Timestamp::now().as_second(),
        latest: tag.to_owned(),
        build_id,
        commit,
        published_at: release.published_at,
        notes: notes.trim().to_owned(),
        assets,
        has_update,
        target,
    })
}
