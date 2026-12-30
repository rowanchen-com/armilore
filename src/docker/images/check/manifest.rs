//! Compare the running platform, not an unrelated architecture in a multi-arch index.
use super::super::digest;
use crate::docker::run;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Serialize, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub(in crate::docker) struct Fingerprint {
    manifest: String,
    config: String,
}

impl Fingerprint {
    pub(in crate::docker) fn pinned(&self, reference: &str) -> String {
        format!("{}@{}", super::split(reference).0, self.manifest)
    }

    pub(in crate::docker) fn valid(&self) -> bool {
        digest(&self.manifest) && digest(&self.config)
    }

    pub(in crate::docker) fn matches_id(&self, id: &str) -> bool {
        id == self.config || id == self.manifest
    }

    pub(in crate::docker) fn matches(&self, container: &Value) -> bool {
        if let Some(platform) = container["ImageManifestDescriptor"]["digest"].as_str() {
            return platform == self.manifest;
        }
        container["Image"]
            .as_str()
            .is_some_and(|id| self.matches_id(id))
    }
}

#[derive(PartialEq, Eq, Hash, Clone)]
pub(super) struct Platform(String, String, String);

impl Platform {
    fn new(os: &str, arch: &str, variant: &str) -> Option<Self> {
        let variant = match (arch, variant) {
            ("arm64", "") => "v8",
            ("amd64", "v1") => "",
            _ => variant,
        };
        if os.is_empty() || arch.is_empty() || arch == "unknown" || os == "unknown" {
            return None;
        }
        Some(Self(os.to_owned(), arch.to_owned(), variant.to_owned()))
    }

    fn descriptor(value: &Value) -> Option<Self> {
        Self::new(
            value["os"].as_str()?,
            value["architecture"].as_str()?,
            value["variant"].as_str().unwrap_or_default(),
        )
    }

    pub fn local(container: &Value, image: &Value) -> Option<Self> {
        Self::descriptor(&container["ImageManifestDescriptor"]["platform"]).or_else(|| {
            Self::new(
                image["Os"].as_str()?,
                image["Architecture"].as_str()?,
                image["Variant"].as_str().unwrap_or_default(),
            )
        })
    }

    pub fn label(&self) -> String {
        [&self.0, &self.1, &self.2]
            .into_iter()
            .map(String::as_str)
            .filter(|v| !v.is_empty())
            .collect::<Vec<_>>()
            .join("/")
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Problem {
    Registry,
    RateLimited,
    Access,
    Platform,
    UnknownManifest,
    Timeout,
}

fn select(data: &Value, platform: &Platform) -> Result<Fingerprint, Problem> {
    let entries = data
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_else(|| std::slice::from_ref(data));
    let mut found = None;
    for row in entries {
        let descriptor = &row["Descriptor"];
        let remote = Platform::descriptor(&descriptor["platform"])
            .or_else(|| Platform::descriptor(&row["Platform"]));
        if remote.as_ref() != Some(platform) {
            continue;
        }
        let config = row["OCIManifest"]["config"]["digest"]
            .as_str()
            .or_else(|| row["SchemaV2Manifest"]["config"]["digest"].as_str())
            .ok_or(Problem::UnknownManifest)?;
        let manifest = descriptor["digest"]
            .as_str()
            .or_else(|| row["Digest"].as_str())
            .ok_or(Problem::UnknownManifest)?;
        let fingerprint = Fingerprint {
            manifest: manifest.to_owned(),
            config: config.to_owned(),
        };
        if !fingerprint.valid() || found.as_ref().is_some_and(|v| v != &fingerprint) {
            return Err(Problem::UnknownManifest);
        }
        found = Some(fingerprint);
    }
    found.ok_or(Problem::Platform)
}

// Use the node's existing Docker CLI registry login. Never copy credentials,
// verbose metadata or registry stderr into task history or the controller.
pub(super) async fn inspect(reference: &str, platform: &Platform) -> Result<Fingerprint, Problem> {
    let output = run(
        &["manifest", "inspect", "--verbose", reference],
        16,
        4 * 1024 * 1024,
    )
    .await
    .map_err(|e| {
        let text = e.to_string().to_ascii_lowercase();
        if text.contains("429") || text.contains("toomanyrequests") || text.contains("rate limit") {
            Problem::RateLimited
        } else if text.contains("denied")
            || text.contains("unauthorized")
            || text.contains("authentication required")
        {
            Problem::Access
        } else if text.contains("timeout") || text.contains("timed out") {
            Problem::Timeout
        } else {
            Problem::Registry
        }
    })?;
    let data = serde_json::from_str(&output).map_err(|_| Problem::UnknownManifest)?;
    select(&data, platform)
}
