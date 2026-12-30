//! On-demand checks are scoped to an installed container on the selected node.
//! Only registry metadata is read. Pulls and restarts require a separate review.
pub(crate) mod jobs;
mod manifest;
mod tags;
pub(in crate::docker) use manifest::Fingerprint;

use crate::docker::{engine::Engine, hex_id, image};
use anyhow::{Context, Result, ensure};
use manifest::{Platform, Problem};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
    time::{Duration, Instant},
};
use tokio::{
    sync::{Mutex, Semaphore},
    time::timeout,
};

struct Candidate {
    target: String,
    fingerprint: Fingerprint,
    version: bool,
    tag_only: bool,
}

type Lookup = std::result::Result<Candidate, Problem>;
struct Snapshot {
    expires: Instant,
    checked_at: i64,
    result: Lookup,
}
type Slot = Arc<Mutex<Option<Snapshot>>>;
type Cache = HashMap<(String, Platform), Slot>;
static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Mutex::default);
static CHECKS: Semaphore = Semaphore::const_new(4);

async fn slot(reference: &str, platform: &Platform) -> Slot {
    let mut cache = CACHE.lock().await;
    if cache.len() >= 512 {
        cache.retain(|_, slot| Arc::strong_count(slot) > 1);
    }
    cache
        .entry((reference.to_owned(), platform.clone()))
        .or_default()
        .clone()
}

pub(in crate::docker) fn split(reference: &str) -> (&str, &str) {
    match reference.rsplit_once(':') {
        Some((name, tag)) if !tag.contains('/') => (name, tag),
        _ => (reference, "latest"),
    }
}

async fn lookup(reference: &str, platform: &Platform) -> Lookup {
    let (name, tag) = split(reference);
    let mut tag_only = true;
    if let Some(search) = tags::Search::new(name, tag)
        && let Ok(Ok(latest)) = timeout(Duration::from_secs(6), search.latest()).await
    {
        if let Some(next) = latest {
            let target = format!("{name}:{next}");
            if target.len() <= 512 && image(&target) {
                match manifest::inspect(&target, platform).await {
                    Ok(fingerprint) => {
                        return Ok(Candidate {
                            target,
                            fingerprint,
                            version: true,
                            tag_only: false,
                        });
                    }
                    Err(Problem::RateLimited) => return Err(Problem::RateLimited),
                    Err(_) => {}
                }
            }
        } else {
            tag_only = false;
        }
    }
    let fingerprint = manifest::inspect(reference, platform).await?;
    Ok(Candidate {
        target: reference.to_owned(),
        fingerprint,
        version: false,
        tag_only,
    })
}

async fn probe(id: &str, shared: Option<&Engine>) -> Result<Value> {
    let _permit = CHECKS.acquire().await?;
    let owned;
    let engine = match shared {
        Some(engine) => engine,
        None => {
            owned = Engine::connect().await?;
            &owned
        }
    };
    let container = engine.inspect(id).await?;
    let reference = container["Config"]["Image"]
        .as_str()
        .filter(|v| image(v))
        .context("missing image reference")?;
    let image_id = container["Image"]
        .as_str()
        .filter(|v| super::digest(v))
        .context("missing container image ID")?;
    let mut response = json!({"id":id,"image":reference,"image_id":image_id});
    if reference.contains('@')
        || reference.starts_with("sha256:")
        || ((12..=64).contains(&reference.len())
            && reference.bytes().all(|v| v.is_ascii_hexdigit()))
    {
        response["state"] = json!("pinned");
        return Ok(response);
    }
    // Inspect by immutable ID. Inspecting the current tag could silently
    // substitute a newer, already pulled image for the one in use.
    let Some(local) = engine
        .image_details(image_id)
        .await?
        .filter(|item| item["Id"] == image_id)
    else {
        response["state"] = json!(Problem::UnknownManifest);
        return Ok(response);
    };
    let Some(platform) = Platform::local(&container, &local) else {
        response["state"] = json!(Problem::Platform);
        return Ok(response);
    };
    response["platform"] = json!(platform.label());
    let slot = slot(reference, &platform).await;
    let mut cached = slot.lock().await;
    if cached
        .as_ref()
        .is_none_or(|item| item.expires <= Instant::now())
    {
        let result = timeout(Duration::from_secs(41), lookup(reference, &platform))
            .await
            .unwrap_or(Err(Problem::Timeout));
        let ttl = if result.is_ok() { 60 } else { 8 };
        *cached = Some(Snapshot {
            expires: Instant::now() + Duration::from_secs(ttl),
            checked_at: jiff::Timestamp::now().as_second(),
            result,
        });
    }
    let snapshot = cached.as_ref().context("missing check result")?;
    response["checked_at"] = json!(snapshot.checked_at);
    match &snapshot.result {
        Ok(candidate) => {
            let same = candidate.fingerprint.matches(&container);
            let unknown = !same
                && !candidate.version
                && local["Descriptor"]["digest"].is_string()
                && !container["ImageManifestDescriptor"]["digest"].is_string()
                && local["Descriptor"]["mediaType"]
                    .as_str()
                    .is_some_and(|kind| kind.contains("index") || kind.contains("manifest.list"));
            response["state"] = json!(if candidate.version {
                "version"
            } else if same {
                "current"
            } else if unknown {
                "unknown_manifest"
            } else {
                "changed"
            });
            response["target"] = json!(candidate.target);
            response["fingerprint"] = json!(candidate.fingerprint);
            response["tag_only"] = json!(candidate.tag_only);
        }
        Err(problem) => response["state"] = json!(problem),
    }
    Ok(response)
}

pub(in crate::docker) async fn container(id: &str, shared: Option<&Engine>) -> Result<Value> {
    ensure!(hex_id(id), "select a full container ID");
    match timeout(Duration::from_secs(51), probe(id, shared)).await {
        Ok(result) => result,
        Err(_) => Ok(json!({"state":"timeout","id":id})),
    }
}
