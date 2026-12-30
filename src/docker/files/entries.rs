//! Directory operations run entirely inside the container, under its configured user.
use super::{exec, valid_path};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::collections::HashMap;

const LIMIT: usize = 3 * 1024 * 1024;

// Keep stat's revision format identical to check_revision in the shared prologue.
// Pass a batch of literal names to stat. Never parse columns from ls or invoke
// a separate Docker command for each child. A leading ./ protects option names.
const LIST: &str = r#"
check_dir "$1"
cd -P "$1"
[ -r . ] && [ -x . ] || exit 27
command -v stat >/dev/null || exit 127
if [ -r /proc/self/mountinfo ]; then
    while read -r mid parent device root target rest; do
        [ "$target" = / ] || printf '@%s\n' "$target"
    done </proc/self/mountinfo
fi
emit() {
    stat -c '%u|%g|%d:%i:%f:%s:%Y:%Z:%y:%z|%n' "$@" || printf '!\n'
}
set --
count=0
for name in * .[!.]* ..?*; do
    [ -e "./$name" ] || [ -L "./$name" ] || continue
    count=$((count + 1))
    if [ "$count" -gt 4000 ]; then printf '!\n'; break; fi
    case "$name" in *[[:cntrl:]]*) printf '!\n'; continue;; esac
    set -- "$@" "./$name"
    if [ "$#" -eq 64 ]; then emit "$@"; set --; fi
done
if [ "$#" -gt 0 ]; then emit "$@"; fi
"#;

// Some BusyBox builds only expose disk usage in KiB.
const SIZE: &str = r#"
check_revision "$1" "$2"
[ -d "$1" ] && [ ! -L "$1" ] || exit 23
command -v du >/dev/null || exit 127
if amount=$(du -sb "$1" 2>/dev/null); then
    printf '1 %s\n' "$amount"
else
    amount=$(du -sk "$1") || exit 27
    printf '1024 %s\n' "$amount"
fi
check_revision "$1" "$2"
"#;

const MKDIR: &str = r#"
parent=$(dirname "$1")
check_dir "$parent"
cd -P "$parent"
[ "$(pwd -P)" = "$parent" ] || exit 21
name=./${1##*/}
[ ! -e "$name" ] && [ ! -L "$name" ] || exit 24
mkdir "$name"
"#;

// Check the live mount namespace as well as Docker's inspect snapshot. A
// recursive remove must never cross a nested bind, even on the same device.
const REMOVE: &str = r#"
parent=$(dirname "$1")
check_dir "$parent"
cd -P "$parent"
[ "$(pwd -P)" = "$parent" ] || exit 21
name=./${1##*/}
[ -r /proc/self/mountinfo ] || exit 25
while read -r mid parent_id device root target rest; do
    case "$target" in "$3"|"$3"/*) exit 25;; esac
done </proc/self/mountinfo
check_revision "$1" "$2"
if [ -L "$name" ] || [ -f "$name" ]; then
    rm "$name"
elif [ -d "$name" ]; then
    rm -r "$name"
else
    exit 23
fi
"#;

fn at_or_below(path: &str, root: &str) -> bool {
    path == root
        || path
            .strip_prefix(root.trim_end_matches('/'))
            .is_some_and(|s| s.starts_with('/'))
}

// A key protects that child from removal. The boolean distinguishes an actual
// mountpoint from a directory containing one, e.g. /etc with /etc/hosts mounted.
#[derive(Default)]
struct Mounts {
    inside: bool,
    children: HashMap<String, bool>,
}

impl Mounts {
    fn add(&mut self, directory: &str, mount: &str) {
        self.inside |= at_or_below(directory, mount);
        if let Some(relative) = mount
            .strip_prefix(directory.trim_end_matches('/'))
            .and_then(|s| s.strip_prefix('/'))
        {
            let (child, direct) = relative
                .split_once('/')
                .map_or((relative, true), |(name, _)| (name, false));
            *self.children.entry(child.to_owned()).or_default() |= direct;
        }
    }
}

pub(super) async fn list(id: &str, path: &str, mounts: &[String]) -> Result<Value> {
    ensure!(valid_path(path), "invalid directory path");
    let raw = exec(id, LIST, &[path], &[], LIMIT).await?;
    let mut info = Mounts::default();
    for target in mounts {
        info.add(path, target);
    }
    let mut entries = Vec::new();
    let mut truncated = false;
    let mut bytes = 0;
    for line in raw.split(|&ch| ch == b'\n').filter(|line| !line.is_empty()) {
        let Ok(line) = std::str::from_utf8(line) else {
            truncated = true;
            continue;
        };
        if let Some(target) = line.strip_prefix('@') {
            let target = target
                .replace(r"\040", " ")
                .replace(r"\011", "\t")
                .replace(r"\012", "\n")
                .replace(r"\134", r"\");
            info.add(path, &target);
            continue;
        }
        if line == "!" {
            truncated = true;
            continue;
        }
        let mut fields = line.splitn(4, '|');
        let uid = fields.next().context("missing uid")?.parse::<u32>()?;
        let gid = fields.next().context("missing gid")?.parse::<u32>()?;
        let revision = fields.next().context("missing revision")?;
        let name = fields
            .next()
            .and_then(|s| s.strip_prefix("./"))
            .context("missing entry name")?;
        let child = format!("{}/{name}", path.trim_end_matches('/'));
        if name.contains('/') || !valid_path(&child) {
            truncated = true;
            continue;
        }
        let mut stat = revision.split(':').skip(2);
        let mode = u32::from_str_radix(stat.next().context("missing mode")?, 16)?;
        let size = stat.next().context("missing size")?.parse::<u64>()?;
        let modified = stat
            .next()
            .context("missing modification time")?
            .parse::<i64>()?;
        let kind = match mode & 0o170000 {
            0o040000 => "dir",
            0o100000 => "file",
            0o120000 => "link",
            _ => "other",
        };
        let entry = json!({
            "name":name, "path":child, "kind":kind, "size":size, "modified":modified,
            "mode":format!("{:04o}",mode & 0o7777), "uid":uid, "gid":gid, "revision":revision,
            "mounted":info.inside || info.children.get(name)==Some(&true),
            "protected":info.children.contains_key(name)
        });
        // Repeating a long absolute parent for every row can dwarf the raw output.
        bytes += serde_json::to_vec(&entry)?.len() + 1;
        if bytes > LIMIT || entries.len() >= 4000 {
            truncated = true;
            break;
        }
        entries.push(entry);
    }
    Ok(json!({"path":path,"entries":entries,"truncated":truncated,"mounted":info.inside}))
}

pub(super) async fn size(id: &str, path: &str, revision: &str) -> Result<Value> {
    ensure!(
        valid_path(path) && path != "/" && !revision.is_empty(),
        "select a directory"
    );
    let raw = exec(id, SIZE, &[path, revision], &[], 8192).await?;
    let mut fields = std::str::from_utf8(&raw)?.split_ascii_whitespace();
    let unit = fields.next().context("missing size unit")?.parse::<u64>()?;
    ensure!(matches!(unit, 1 | 1024), "unexpected size unit");
    let count = fields
        .next()
        .context("missing directory size")?
        .parse::<u64>()?;
    let bytes = count.checked_mul(unit).context("directory size overflow")?;
    Ok(json!({"size":bytes}))
}

pub(super) async fn mkdir(id: &str, path: &str) -> Result<()> {
    ensure!(valid_path(path) && path != "/", "invalid directory path");
    exec(id, MKDIR, &[path], &[], 1024).await?;
    Ok(())
}

pub(super) async fn remove(id: &str, path: &str, revision: &str, mounts: &[String]) -> Result<()> {
    ensure!(
        valid_path(path) && path != "/" && !revision.is_empty(),
        "select a container entry"
    );
    ensure!(
        !mounts.iter().any(|m| at_or_below(m, path)),
        super::PROTECTED
    );
    let encoded = path.replace('\\', r"\134").replace(' ', r"\040");
    exec(id, REMOVE, &[path, revision, &encoded], &[], 1024).await?;
    Ok(())
}
