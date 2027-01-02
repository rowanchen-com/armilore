//! Templates are copied once, when publishing an empty site for the first time.
use crate::db::Database;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Page {
    Static,
    Php,
    NotFound,
}

impl Page {
    pub(crate) fn file(self) -> &'static str {
        match self {
            Self::Static => "index.html",
            Self::Php => "index.php",
            Self::NotFound => "404.html",
        }
    }

    pub(crate) fn builtin(self) -> String {
        let (title, detail) = match self {
            Self::Static => ("Site ready", "Replace index.html to publish your website."),
            Self::Php => (
                "Site ready",
                "PHP is running. Replace index.php to publish your website.",
            ),
            Self::NotFound => ("404 · Page not found", "Check the address and try again."),
        };
        let prefix = if matches!(self, Self::Php) {
            "<?php header('Content-Type: text/html; charset=utf-8'); ?>\n"
        } else {
            ""
        };
        format!(
            r#"{prefix}<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{title}</title>
  <style>
    :root {{ color-scheme: light dark; font: 16px/1.6 system-ui, sans-serif; }}
    body {{ margin: 0; min-height: 90vh; display: grid; place-items: center; }}
    main {{ max-width: 36rem; padding: 2rem; }}
    h1 {{ font-size: 2rem; line-height: 1.2; letter-spacing: -.03em; }}
  </style>
</head>
<body>
  <main>
    <h1>{title}</h1>
    <p>{detail}</p>
  </main>
</body>
</html>
"#
        )
    }

    fn key(self) -> String {
        format!("websites.default.{}", self.file())
    }

    pub(crate) fn load(self, db: &Database) -> Result<String> {
        Ok(db
            .get_setting(&self.key())?
            .unwrap_or_else(|| self.builtin()))
    }

    pub(crate) fn save(self, db: &Database, content: &str) -> Result<()> {
        if content == self.builtin() {
            db.with_conn(|conn| {
                conn.execute("DELETE FROM settings WHERE key = ?1", [self.key()])?;
                Ok(())
            })
        } else {
            db.set_setting(&self.key(), content)
        }
    }

    pub(crate) fn index(kind: &str, indexes: &str) -> Option<Self> {
        match (kind, indexes.split_whitespace().next()?) {
            ("php", "index.php") => Some(Self::Php),
            ("php" | "static", "index.html") => Some(Self::Static),
            _ => None,
        }
    }
}

// Pin each directory while walking the path so a symlink swap cannot redirect
// template writes or cleanup to another tree.
pub(crate) fn pinned(dir: &File) -> PathBuf {
    PathBuf::from(format!("/proc/self/fd/{}", dir.as_raw_fd()))
}

fn open_dir(path: &Path) -> std::io::Result<File> {
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
        .open(path)
}

pub(crate) fn open_root(sites: &Path, docroot: &Path) -> Result<File> {
    let mut dir = open_dir(Path::new("/"))?;
    for part in sites.strip_prefix("/")?.components() {
        ensure!(
            matches!(part, std::path::Component::Normal(_)),
            "invalid site directory"
        );
        dir = open_dir(&pinned(&dir).join(part))?;
    }
    let relative = docroot.strip_prefix(sites)?;
    ensure!(!relative.as_os_str().is_empty(), "missing site directory");
    for part in relative.components() {
        ensure!(
            matches!(part, std::path::Component::Normal(_)),
            "invalid site directory"
        );
        dir = open_dir(&pinned(&dir).join(part))?;
    }
    Ok(dir)
}

pub(crate) struct InitialPages {
    dir: File,
    files: Vec<(PathBuf, File, String)>,
}

impl InitialPages {
    pub(crate) fn create(db: &Database, sites: &Path, docroot: &Path, index: Page) -> Result<Self> {
        let dir = open_root(sites, docroot)?;
        let mut pages = Self {
            dir,
            files: Vec::new(),
        };
        let root = pinned(&pages.dir);
        if fs::read_dir(&root)?.next().transpose()?.is_some() {
            return Ok(pages);
        }
        for page in [index, Page::NotFound] {
            let text = page.load(db)?;
            let path = root.join(page.file());
            let mut file = OpenOptions::new()
                .read(true)
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&path)
                .with_context(|| format!("cannot create {}", page.file()))?;
            let result = file
                .write_all(text.as_bytes())
                .and_then(|()| file.set_permissions(fs::Permissions::from_mode(0o644)));
            if let Err(error) = result {
                remove_own(&path, &file);
                return Err(error.into());
            }
            pages.files.push((path, file, text));
        }
        Ok(pages)
    }

    pub(crate) fn commit(mut self) {
        self.files.clear();
    }
}

pub(super) fn remove_own(path: &Path, file: &File) {
    if let (Ok(created), Ok(current)) = (file.metadata(), fs::symlink_metadata(path))
        && current.dev() == created.dev()
        && current.ino() == created.ino()
        && let Err(error) = fs::remove_file(path)
    {
        tracing::warn!(%error, "cannot remove initial website page");
    }
}

impl Drop for InitialPages {
    fn drop(&mut self) {
        for (path, file, text) in &self.files {
            // Leave a file edited by the owner during a failed reload alone.
            let mut actual = vec![0; text.len()];
            if file.metadata().is_ok_and(|m| m.len() == text.len() as u64)
                && file.read_exact_at(&mut actual, 0).is_ok()
                && actual == text.as_bytes()
            {
                remove_own(path, file);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_once_and_undo_only_unchanged_files() -> Result<()> {
        let root = std::env::temp_dir().join(format!("armilore-init-{}", uuid::Uuid::new_v4()));
        let sites = root.join("sites");
        let docroot = sites.join("example.test/public");
        fs::create_dir_all(&docroot)?;
        let db = Database::open(&root.join("panel.db"))?;
        Page::Static.save(&db, "first")?;
        Page::NotFound.save(&db, "missing")?;
        let initial = InitialPages::create(&db, &sites, &docroot, Page::Static)?;
        let index = docroot.join("index.html");
        let missing = docroot.join("404.html");
        assert_eq!(fs::read_to_string(&index)?, "first");
        assert_eq!(fs::read_to_string(&missing)?, "missing");
        // An edit with exactly the same byte count must survive rollback.
        fs::write(&index, "owner")?;
        drop(initial);
        assert_eq!(fs::read_to_string(&index)?, "owner");
        assert!(!missing.exists());
        InitialPages::create(&db, &sites, &docroot, Page::Php)?.commit();
        assert!(!docroot.join("index.php").exists());
        assert!(!missing.exists());

        fs::remove_file(&index)?;
        InitialPages::create(&db, &sites, &docroot, Page::Php)?.commit();
        assert_eq!(
            fs::read_to_string(docroot.join("index.php"))?,
            Page::Php.builtin()
        );
        Page::NotFound.save(&db, &Page::NotFound.builtin())?;
        assert_eq!(Page::NotFound.load(&db)?, Page::NotFound.builtin());
        assert_eq!(fs::read_to_string(&missing)?, "missing");

        let link = sites.join("linked");
        std::os::unix::fs::symlink(&docroot, &link)?;
        assert!(InitialPages::create(&db, &sites, &link, Page::Static).is_err());
        drop(db);
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn only_seed_matching_entry_points() {
        assert!(matches!(
            Page::index("static", "index.html index.htm"),
            Some(Page::Static)
        ));
        assert!(matches!(
            Page::index("php", "index.php index.html"),
            Some(Page::Php)
        ));
        assert!(Page::index("proxy", "index.html").is_none());
        assert!(Page::index("static", "app.html index.html").is_none());
        assert!(Page::index("static", "index.php").is_none());
    }
}
