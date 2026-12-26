//! Text operations for the agent's managed sites. Directory listing remains
//! read-only everywhere else. No client-supplied paths are used for history.
use crate::config::Layout;
use anyhow::Result;
use serde_json::Value;

const LIMIT: usize = 512 * 1024;

pub(super) fn handle(layout: &Layout, method: &str, params: &Value) -> Result<Value> {
    #[cfg(target_os = "linux")]
    {
        linux::handle(layout, method, params)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (layout, method, params, LIMIT);
        anyhow::bail!("managed site files require a Linux agent")
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use crate::auth::sha256_hex;
    use anyhow::{Context, bail, ensure};
    use serde::Deserialize;
    use serde_json::json;
    use std::os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    };
    use std::{
        fs::{self, File, OpenOptions, Permissions},
        io::{Read, Write},
        path::{Component, Path, PathBuf},
    };

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Request {
        path: String,
        #[serde(default)]
        content: String,
        #[serde(default)]
        revision: String,
        #[serde(default)]
        previous: String,
    }

    fn anchored(dir: &File) -> PathBuf {
        PathBuf::from(format!("/proc/self/fd/{}", dir.as_raw_fd()))
    }

    // Open each component relative to the previous directory handle. Ancestor
    // symlinks and directory replacements cannot redirect a pending write.
    fn directory(base: &Path, relative: &Path) -> Result<File> {
        let mut opts = OpenOptions::new();
        opts.read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY);
        let mut dir = opts.open(base)?;
        for part in relative.components() {
            let Component::Normal(name) = part else {
                bail!("invalid path component")
            };
            dir = opts.open(anchored(&dir).join(name))?;
        }
        Ok(dir)
    }

    fn read(path: &Path, limit: usize) -> Result<(String, fs::Metadata)> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)?;
        let meta = file.metadata()?;
        ensure!(
            meta.is_file()
                && meta.nlink() == 1
                && meta.len() <= limit as u64
                && meta.mode() & 0o7000 == 0,
            "expected a regular text file up to 512 KiB with a single link"
        );
        let mut content = String::new();
        file.take((limit + 1) as u64).read_to_string(&mut content)?;
        ensure!(
            content.len() <= limit && !content.contains('\0'),
            "expected UTF-8 text"
        );
        Ok((content, meta))
    }

    fn history(layout: &Layout, path: &Path, create: bool) -> Result<PathBuf> {
        let dir = layout.recovery_dir.join("agent-files");
        for folder in [
            layout.root.join("panel"),
            layout.recovery_dir.clone(),
            dir.clone(),
        ] {
            if create && !folder.try_exists()? {
                use std::os::unix::fs::DirBuilderExt;
                fs::DirBuilder::new().mode(0o700).create(&folder)?;
            }
            if let Ok(meta) = folder.symlink_metadata() {
                ensure!(meta.is_dir(), "invalid history directory");
            }
        }
        Ok(dir.join(sha256_hex(path.as_os_str().as_encoded_bytes())))
    }

    pub(super) fn handle(layout: &Layout, method: &str, params: &Value) -> Result<Value> {
        let req: Request = serde_json::from_value(params.clone())?;
        ensure!(
            req.path.len() <= 4096
                && !req.path.chars().any(char::is_control)
                && req.content.len() <= LIMIT
                && !req.content.contains('\0'),
            "invalid path or content"
        );
        let logical = Path::new(&req.path);
        let relative = logical
            .strip_prefix(&layout.sites_dir)
            .context("choose a file inside the managed sites folder")?;
        ensure!(
            relative
                .components()
                .all(|p| matches!(p, Component::Normal(_))),
            "invalid site path"
        );
        let name = relative.file_name().context("missing file name")?;
        let dir = directory(
            &layout.sites_dir,
            relative.parent().context("invalid path")?,
        )?;
        let path = anchored(&dir).join(name);
        if method == "files.mkdir" {
            fs::create_dir(&path)?;
            dir.sync_all()?;
            return Ok(json!({"created":true}));
        }
        let creating = method == "files.create";
        let old = if creating {
            None
        } else {
            Some(read(&path, LIMIT)?)
        };
        let saved = history(layout, relative, false)?;
        let previous = match saved.symlink_metadata() {
            Ok(_) if !creating => {
                let history = read(&saved, LIMIT + 65)?.0;
                history.split_once('\n').and_then(|(expected, prior)| {
                    old.as_ref().and_then(|(body, _)| {
                        (sha256_hex(body) == expected && prior.len() <= LIMIT)
                            .then(|| prior.to_owned())
                    })
                })
            }
            Ok(_) => None,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
        if method == "files.read" {
            let (content, _) = old.context("missing file")?;
            return Ok(json!({"revision":sha256_hex(&content),"content":content,
                "previous":previous.as_ref().map(sha256_hex)}));
        }
        let data = match method {
            "files.restore" => {
                let prev = previous.context("no previous revision")?;
                ensure!(
                    sha256_hex(&prev) == req.previous,
                    "previous revision changed; reopen the file"
                );
                prev
            }
            "files.save" | "files.create" => req.content,
            _ => bail!("unsupported file operation"),
        };
        if let Some((ref body, _)) = old {
            ensure!(
                sha256_hex(body) == req.revision,
                "file changed; reopen before saving"
            );
            if *body == data {
                return Ok(json!({"revision":req.revision,"unchanged":true}));
            }
        }
        let tmp = anchored(&dir).join(format!(".armilore-{}", uuid::Uuid::new_v4().simple()));
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&tmp)?;
        let result = (|| -> Result<()> {
            file.write_all(data.as_bytes())?;
            if let Some((_, ref meta)) = old {
                use std::os::unix::fs::fchown;
                fchown(&file, Some(meta.uid()), Some(meta.gid()))?;
                file.set_permissions(Permissions::from_mode(meta.mode() & 0o777))?;
            } else {
                file.set_permissions(Permissions::from_mode(0o644))?;
            }
            file.sync_all()?;
            if let Some((body, meta)) = old {
                let saved = history(layout, relative, true)?;
                let (latest, now) = read(&path, LIMIT)?;
                ensure!(
                    now.ino() == meta.ino() && now.dev() == meta.dev() && latest == body,
                    "file changed during save"
                );
                // Only offer history that belongs to the current contents. An
                // unrelated replacement at the same path invalidates the previous copy.
                let next = format!("{}\n{body}", sha256_hex(&data));
                let mut backup = crate::ops::FileBackup::capture_optional(&[&saved])?;
                backup.apply_writes(&[(&saved, next.as_bytes())])?;
                let commit = (|| -> Result<()> {
                    let (current, current_meta) = read(&path, LIMIT)?;
                    ensure!(
                        current == body
                            && current_meta.ino() == meta.ino()
                            && current_meta.dev() == meta.dev()
                            && current_meta.mode() == meta.mode()
                            && current_meta.uid() == meta.uid()
                            && current_meta.gid() == meta.gid(),
                        "file or permissions changed; reopen before saving"
                    );
                    fs::rename(&tmp, &path)?;
                    Ok(())
                })();
                if let Err(e) = commit {
                    backup
                        .rollback()
                        .with_context(|| format!("{e}; cannot restore previous history"))?;
                    return Err(e);
                }
            } else {
                fs::hard_link(&tmp, &path)?;
                if saved.symlink_metadata().is_ok_and(|m| m.is_file()) {
                    let _ = fs::remove_file(&saved);
                }
                fs::remove_file(&tmp)?;
            }
            dir.sync_all()?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        result?;
        Ok(json!({"revision":sha256_hex(data)}))
    }
}
