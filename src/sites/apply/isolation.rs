//! Only manage exact Armilore markers. The server-side FastCGI parameter
//! enforces the limit even when PHP caches or ignores per-directory INIs.
use super::{AppState, Site, fetch_site, nginx};
use crate::sites::defaults::{open_root, pinned, remove_own};
use anyhow::{Context, Result, ensure};
use std::fs::{File, OpenOptions, Permissions};
use std::io::{ErrorKind, Write};
use std::os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::PathBuf;

struct Marker {
    dir: File,
    text: String,
    file: File,
}

impl Marker {
    fn cleanup(&self) {
        if self.matches() {
            remove_own(&pinned(&self.dir).join(".user.ini"), &self.file);
        }
    }
    fn matches(&self) -> bool {
        let mut bytes = vec![0; self.text.len()];
        self.file
            .metadata()
            .is_ok_and(|m| m.is_file() && m.nlink() == 1 && m.len() == bytes.len() as u64)
            && self.file.read_exact_at(&mut bytes, 0).is_ok()
            && bytes == self.text.as_bytes()
    }
}

fn root(state: &AppState, site: &Site) -> Result<Option<(PathBuf, PathBuf)>> {
    if site.spec["open_basedir"] != true || site.site_type != "php" {
        return Ok(None);
    }
    let base = site.paths(state)?.site_dir;
    let dir = nginx::resolve_docroot(
        site.spec["root"].as_str(),
        &base.join(nginx::site_folder(&site.primary_domain)),
    )?;
    ensure!(
        !dir.to_string_lossy()
            .contains([':', '"', '\n', '\r', ';', '$', '\\']),
        "unsupported open_basedir path"
    );
    Ok(Some((base, dir)))
}

fn open(state: &AppState, site: &Site, create: bool) -> Result<Option<Marker>> {
    let Some((base, path)) = root(state, site)? else {
        return Ok(None);
    };
    let dir = match open_root(&base, &path) {
        Ok(dir) => dir,
        Err(e)
            if (!create || !site.enabled)
                && e.downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == ErrorKind::NotFound) =>
        {
            return Ok(None);
        }
        Err(e) => return Err(e),
    };
    let name = pinned(&dir).join(".user.ini");
    let text = format!(
        "; Managed by Armilore, site {}\nopen_basedir=\"{}/:/tmp/\"\n",
        site.id,
        path.display()
    );
    let mut options = OpenOptions::new();
    options
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    if create {
        match options
            .clone()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&name)
        {
            Ok(mut file) => {
                if let Err(e) = file
                    .write_all(text.as_bytes())
                    .and_then(|_| file.set_permissions(Permissions::from_mode(0o644)))
                {
                    remove_own(&name, &file);
                    return Err(e.into());
                }
                return Ok(Some(Marker { dir, text, file }));
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.into()),
        }
    }
    let file = match options.open(&name) {
        Err(e) if !create && e.kind() == ErrorKind::NotFound => return Ok(None),
        result => result.context("cannot read existing INI")?,
    };
    let marker = Marker { dir, text, file };
    if create {
        ensure!(
            marker.matches(),
            "refusing to overwrite an existing .user.ini"
        );
        return Ok(None);
    }
    Ok(Some(marker))
}

pub(super) struct Change {
    created: Option<Marker>,
    obsolete: Option<Marker>,
}
impl Change {
    pub(super) fn stage(state: &AppState, site: &Site) -> Result<Self> {
        let obsolete = if let Some(old) = fetch_site(state, site.id)?
            && root(state, &old)? != root(state, site)?
        {
            open(state, &old, false)?
        } else {
            None
        };
        Ok(Self {
            created: open(state, site, true)?,
            obsolete,
        })
    }
    pub(super) fn commit(mut self) {
        self.created = None;
        if let Some(old) = self.obsolete.take() {
            old.cleanup()
        }
    }
}
impl Drop for Change {
    fn drop(&mut self) {
        if let Some(marker) = self.created.take() {
            marker.cleanup()
        }
    }
}
pub(super) fn remove_previous(state: &AppState, site: &Site) {
    if let Ok(Some(marker)) = open(state, site, false) {
        marker.cleanup()
    }
}
