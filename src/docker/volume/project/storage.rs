//! Match each unique persistent data source to its Compose destinations.
use super::Mount;
use crate::{ops::bounded_output, state::AppState};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tokio::process::Command;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Extra {
    pub volume: bool,
    pub source: String,
    pub targets: Vec<String>,
    pub revision: String,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Storage {
    pub binds: Vec<PathBuf>,
    #[serde(default)]
    pub extras: Vec<Extra>,
    #[serde(default)]
    pub(crate) mounts: Vec<Mount>,
}

impl Storage {
    pub(crate) async fn collect(
        state: &AppState,
        root: PathBuf,
        mounts: Vec<Mount>,
    ) -> Result<Self> {
        let mut binds = Vec::new();
        let mut extras: Vec<Extra> = Vec::new();
        let mut protected = Vec::new();
        for mount in &mounts {
            let path = Path::new(&mount.source);
            if !mount.volume && path.starts_with(&root) {
                binds.push(path.to_owned());
                continue;
            }
            if let Some(item) = extras
                .iter_mut()
                .find(|item| item.volume == mount.volume && item.source == mount.source)
            {
                item.targets.push(mount.target.clone());
                continue;
            }
            let revision = if mount.volume {
                super::revision(&mount.source).await?
            } else {
                if protected.is_empty() {
                    protected.push(root.clone());
                    protected.push(crate::docker::docker_root().await?);
                    protected.extend(
                        [
                            "/etc", "/boot", "/usr", "/root", "/bin", "/sbin", "/lib", "/lib64",
                            "/var/run",
                        ]
                        .map(PathBuf::from),
                    );
                }
                let copy = state.clone();
                let src = mount.source.clone();
                let deny = protected.clone();
                let revision = tokio::task::spawn_blocking(move || {
                    crate::backups::directory::project_plan(&copy, &src, &deny)
                })
                .await??;
                protected.push(path.to_owned());
                revision
            };
            extras.push(Extra {
                volume: mount.volume,
                source: mount.source.clone(),
                targets: vec![mount.target.clone()],
                revision,
            });
        }
        binds.sort();
        binds.dedup();
        ensure!(
            extras.is_empty() || !binds.contains(&root),
            "mount only application subdirectories alongside external storage"
        );
        Ok(Storage {
            binds,
            extras,
            mounts,
        })
    }
}
async fn size(path: &Path) -> Result<u64> {
    let mut cmd = Command::new("du");
    cmd.args(["-sbx", "--"]).arg(path);
    Ok(bounded_output(&mut cmd, 90)
        .await
        .context("cannot measure project files")?
        .split_whitespace()
        .next()
        .context("missing directory size")?
        .parse()?)
}

impl Storage {
    pub(crate) fn matches(&self, other: &Self) -> bool {
        self.binds == other.binds && self.extras == other.extras && self.mounts == other.mounts
    }

    pub(crate) async fn estimate(
        &self,
        state: &AppState,
        root: &Path,
        bundle: bool,
    ) -> Result<(u64, crate::ops::ArchiveSpace)> {
        let bytes = self.size(root).await?;
        let required = if !bundle && self.extras.is_empty() {
            bytes
        } else {
            bytes.saturating_mul(2)
        };
        let destination = crate::backups::object_dir(state);
        let space = tokio::task::spawn_blocking(move || {
            // A first preview must not create directories. Once the archive
            // store exists it may be mounted on a separate filesystem.
            let root = match destination.symlink_metadata() {
                Ok(meta) => {
                    ensure!(meta.is_dir(), "invalid backup directory");
                    destination.as_path()
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    destination.parent().context("invalid backup root")?
                }
                Err(err) => return Err(err.into()),
            };
            crate::ops::archive_space(&root.canonicalize()?, required)
        })
        .await??;
        Ok((bytes, space))
    }

    async fn size(&self, root: &Path) -> Result<u64> {
        let mut total = size(root).await?;
        let mut names = Vec::new();
        for extra in &self.extras {
            if extra.volume {
                names.push(extra.source.as_str());
            } else {
                total = total.saturating_add(size(Path::new(&extra.source)).await?);
            }
        }
        Ok(total.saturating_add(super::bytes(&names).await?))
    }
}
