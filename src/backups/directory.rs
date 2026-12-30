//! Directory backups share file-manager access rules. Only publish restored
//! data into a new path, even if the original directory is missing.
use super::archive;
use crate::{files, state::AppState};
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// One tar pattern per line. Pass each pattern in a single --exclude= argument,
/// with no shell expansion, so spaces and leading hyphens stay literal.
pub(crate) fn exclusions(scope: &str, raw: &str) -> Result<String> {
    ensure!(
        raw.len() <= 8192 && (scope == "directory" || raw.is_empty()),
        "invalid directory exclusions"
    );
    let mut rules = std::collections::BTreeSet::new();
    for line in raw.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let pattern = line.trim_end_matches('/');
        ensure!(
            !pattern.is_empty()
                && pattern.len() <= 512
                && !pattern.chars().any(char::is_control)
                && !pattern.chars().all(|c| matches!(c, '*' | '?' | '.' | '/'))
                && !pattern
                    .split('/')
                    .any(|part| matches!(part, "" | "." | "..")),
            "use relative exclusion patterns, one per line"
        );
        rules.insert(pattern);
    }
    ensure!(rules.len() <= 128, "at most 128 directory exclusions");
    Ok(rules.into_iter().collect::<Vec<_>>().join("\n"))
}

// Pin the object, not its contents. Normal writes and changes to the list
// of children must not invalidate a recurring job.
pub(super) fn identity(meta: &fs::Metadata) -> Result<String> {
    ensure!(meta.is_dir(), "directory was replaced");
    let born = meta
        .created()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|t| t.as_nanos());
    {
        use std::os::unix::fs::MetadataExt;
        Ok(crate::auth::sha256_hex(format!(
            "{}:{}:{born:?}",
            meta.dev(),
            meta.ino()
        )))
    }
}

pub(crate) fn plan(state: &AppState, raw: &str) -> Result<String> {
    let path = checked(state, raw, None)?;
    let anchor = Anchor::open(&path)?;
    identity(&anchor.path.metadata()?)
}

/// A bind-mounted alias may have a different canonical path on the same
/// filesystem. Resolve it against the project, Docker and other sources too.
pub(crate) fn project_plan(state: &AppState, raw: &str, protected: &[PathBuf]) -> Result<String> {
    let path = Path::new(raw);
    ensure!(
        path.components().count() >= 3
            && !protected
                .iter()
                .any(|base| path.starts_with(base) || base.starts_with(path)),
        "use a dedicated non-overlapping application data directory: {raw}"
    );
    let revision = plan(state, raw)?;
    crate::ops::mounts::verify(path, true, protected)?;
    Ok(revision)
}

pub(crate) fn confirm(state: &AppState, path: &str, expected: &str) -> Result<()> {
    ensure!(
        plan(state, path)? == expected,
        "directory changed; select the backup source again"
    );
    Ok(())
}

pub(super) struct Selection {
    pub(super) identity: String,
    pub(super) rules: String,
}

pub(crate) async fn create(
    state: &AppState,
    path: &str,
    storage: i64,
    task: super::BackupTask,
    rules: &str,
    expected: &str,
) -> Result<serde_json::Value> {
    let source = super::BackupSource::Directory(Selection {
        identity: expected.to_owned(),
        rules: exclusions("directory", rules)?,
    });
    super::create_locked(
        state,
        "directory",
        path,
        storage,
        "",
        Some(task),
        Some(source),
    )
    .await
}

// A restore may recreate a missing source at its original location. Otherwise
// the new tree must be separate, including through a bind-mounted parent.
fn checked(state: &AppState, raw: &str, restore_from: Option<&str>) -> Result<PathBuf> {
    let create = restore_from.is_some();
    ensure!(
        !raw.is_empty()
            && raw.len() <= 4095
            && !raw.chars().any(char::is_control)
            && raw.trim() == raw,
        "choose an absolute directory path"
    );
    let path = files::resolve_mutation(state, raw, create)?;
    ensure!(
        path.as_os_str() == std::ffi::OsStr::new(raw),
        "use the real path without symbolic links or trailing separators"
    );
    let mut protected = vec![
        state.layout.panel_dir().canonicalize()?,
        state.layout.backup_dir.canonicalize()?,
        state.layout.recovery_dir.canonicalize()?,
    ];
    if let Some(original) = restore_from
        && path != Path::new(original)
    {
        protected.push(PathBuf::from(original));
    }
    for dir in &protected {
        ensure!(
            !path.starts_with(dir) && !dir.starts_with(&path),
            "directory overlaps protected data or the original backup source"
        );
    }
    {
        for root in ["/proc", "/sys", "/dev", "/run"] {
            ensure!(
                !path.starts_with(root),
                "choose a persistent data directory"
            );
            protected.push(PathBuf::from(root));
        }
        crate::ops::mounts::verify(&path, !create, &protected)?;
    }
    if create {
        ensure!(
            matches!(path.symlink_metadata(),Err(e) if e.kind()==std::io::ErrorKind::NotFound),
            "restore destination already exists or cannot be checked"
        );
    } else {
        ensure!(path.symlink_metadata()?.is_dir(), "select a directory");
    }
    Ok(path)
}

// A directory may be renamed while tar is working. On Linux the open
// descriptor anchors the child cwd and the final no-replace rename.
struct Anchor {
    path: PathBuf,
    _handle: fs::File,
}

impl Anchor {
    fn open(root: &Path) -> Result<Self> {
        {
            use std::os::{fd::AsRawFd, unix::fs::OpenOptionsExt};
            let handle = fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
                .open(root)?;
            let path = PathBuf::from(format!("/proc/self/fd/{}", handle.as_raw_fd()));
            ensure!(
                path.canonicalize()? == root,
                "directory moved during selection"
            );
            Ok(Self {
                path,
                _handle: handle,
            })
        }
    }
}

pub(super) fn backup(
    state: &AppState,
    raw: &str,
    dst: &Path,
    task: Option<i64>,
    selection: &Selection,
) -> Result<()> {
    let path = checked(state, raw, None)?;
    let anchor = Anchor::open(&path)?;
    let before = anchor.path.metadata()?;
    ensure!(
        identity(&before)? == selection.identity,
        "directory changed while waiting; select the backup source again"
    );
    archive::archive_contents(&anchor.path, dst, task, &selection.rules)?;
    let verify = || -> Result<()> {
        let current = checked(state, raw, None)?;
        ensure!(
            crate::ops::metadata_unchanged(&before, &current.symlink_metadata()?)?,
            "source directory changed during backup"
        );
        Ok(())
    };
    if let Err(err) = verify() {
        fs::remove_file(dst).context("remove inconsistent directory backup")?;
        return Err(err);
    }
    Ok(())
}

pub(super) fn parent_identity(state: &AppState, src: &str, raw: &str) -> Result<String> {
    let target = checked(state, raw, Some(src))?;
    let anchor = Anchor::open(target.parent().context("missing restore parent")?)?;
    identity(&anchor.path.metadata()?)
}

pub(super) fn restore(
    state: &AppState,
    src: &str,
    raw: &str,
    archive: &Path,
    expected: &str,
) -> Result<()> {
    let target = checked(state, raw, Some(src))?;
    let parent = target.parent().context("missing restore parent")?;
    let anchor = Anchor::open(parent)?;
    ensure!(
        identity(&anchor.path.metadata()?)? == expected,
        "restore parent changed; select the destination again"
    );
    let output = anchor
        .path
        .join(target.file_name().context("invalid restore name")?);
    let staged = archive::unpack_contents(archive, &output)?;
    ensure!(
        checked(state, raw, Some(src))? == target && anchor.path.canonicalize()? == parent,
        "restore directory changed during extraction"
    );
    staged.install(&output, None, || {
        ensure!(
            anchor.path.canonicalize()? == parent,
            "restore directory moved"
        );
        Ok(())
    })
}
