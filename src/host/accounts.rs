//! Local Linux identity inventory and account operations.
use super::run_host_timeout;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::path::{Component, Path};

#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum PasswordState {
    Unlocked,
    Locked,
    Unset,
    Unknown,
}

#[derive(Serialize)]
struct User {
    name: String,
    uid: u32,
    gid: u32,
    home: String,
    shell: String,
    system: bool,
    password: PasswordState,
}

#[derive(Serialize)]
struct Group {
    name: String,
    gid: u32,
    system: bool,
    members: BTreeSet<String>,
}

#[derive(Serialize)]
pub(crate) struct Inventory {
    users: Vec<User>,
    groups: Vec<Group>,
}

fn password_states() -> HashMap<String, PasswordState> {
    let Ok(raw) = crate::ops::reader::text("/etc/shadow") else {
        return HashMap::new();
    };
    raw.lines()
        .filter_map(|line| {
            let mut fields = line.split(':');
            let name = fields.next()?;
            let state = match fields.next()? {
                "" => PasswordState::Unset,
                // Only offer unlock if removing one lock would restore a password.
                field
                    if field.starts_with('*')
                        || field == "!"
                        || field.starts_with("!!")
                        || field.starts_with("!*") =>
                {
                    PasswordState::Unset
                }
                field if field.starts_with('!') => PasswordState::Locked,
                _ => PasswordState::Unlocked,
            };
            Some((name.to_owned(), state))
        })
        .collect()
}

fn valid_name(value: &str) -> bool {
    value.len() <= 32
        && value
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_lowercase() || b == b'_')
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_-".contains(&b))
        && !matches!(value, "root" | "armilore" | "nobody" | "nogroup")
}

fn valid_shell(shell: &str) -> bool {
    let allowed = matches!(
        shell,
        "/bin/sh" | "/bin/bash" | "/bin/false" | "/usr/sbin/nologin" | "/sbin/nologin"
    ) || crate::ops::reader::text("/etc/shells")
        .is_ok_and(|list| list.lines().any(|v| v.trim() == shell));
    allowed && shell.starts_with('/') && !shell.contains(':') && Path::new(shell).is_file()
}

fn check_home(value: &str) -> Result<()> {
    let path = Path::new(value);
    ensure!(
        path.is_absolute()
            && path.file_name().is_some()
            && value.len() <= 512
            && !value.chars().any(|c| c.is_control() || c == ':')
            && !path.components().any(|c| c == Component::ParentDir),
        "invalid home directory"
    );
    ensure!(
        path.symlink_metadata()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound),
        "home directory is not available"
    );
    Ok(())
}

pub(crate) fn inventory() -> Result<Inventory> {
    let defs = crate::ops::reader::text("/etc/login.defs").unwrap_or_default();
    let limit = |key: &str, default: u32| {
        defs.lines()
            .find_map(|line| {
                let mut fields = line.split_whitespace();
                if fields.next()? != key {
                    return None;
                }
                fields.next()?.parse::<u32>().ok()
            })
            .unwrap_or(default)
    };
    let uids = limit("UID_MIN", 1000).max(1)..=limit("UID_MAX", 60000);
    let gids = limit("GID_MIN", 1000).max(1)..=limit("GID_MAX", 60000);
    let states = password_states();
    let mut primary = HashMap::<u32, BTreeSet<String>>::new();
    let passwd = crate::ops::reader::text("/etc/passwd").context("cannot read local users")?;
    let mut users = Vec::new();
    for line in passwd
        .lines()
        .filter(|line| !line.is_empty() && !line.starts_with(['#', '+', '-']))
    {
        let fields = line.splitn(7, ':').collect::<Vec<_>>();
        ensure!(fields.len() == 7, "invalid user record");
        let name = fields[0];
        let uid = fields[2].parse::<u32>().context("invalid uid")?;
        let gid = fields[3].parse::<u32>().context("invalid gid")?;
        primary.entry(gid).or_default().insert(name.to_owned());
        users.push(User {
            name: name.to_owned(),
            uid,
            gid,
            home: fields[5].to_owned(),
            shell: fields[6].to_owned(),
            system: !uids.contains(&uid) || !valid_name(name),
            password: states.get(name).copied().unwrap_or(PasswordState::Unknown),
        });
    }
    let contents = crate::ops::reader::text("/etc/group").context("cannot read local groups")?;
    let mut groups = Vec::new();
    for line in contents
        .lines()
        .filter(|line| !line.is_empty() && !line.starts_with(['#', '+', '-']))
    {
        let fields = line.splitn(4, ':').collect::<Vec<_>>();
        ensure!(fields.len() == 4, "invalid group record");
        let name = fields[0];
        let gid = fields[2].parse::<u32>().context("invalid gid")?;
        let mut members = primary.get(&gid).cloned().unwrap_or_default();
        members.extend(
            fields[3]
                .split(',')
                .filter(|s| !s.is_empty())
                .map(str::to_owned),
        );
        groups.push(Group {
            name: name.to_owned(),
            gid,
            system: !gids.contains(&gid) || !valid_name(name),
            members,
        });
    }
    users.sort_by_key(|user| (user.system, user.uid));
    groups.sort_by_key(|group| (group.system, group.gid));
    Ok(Inventory { users, groups })
}

#[derive(Deserialize)]
pub(crate) struct NewUser {
    pub name: String,
    shell: String,
    home: Option<String>,
    #[serde(default)]
    groups: BTreeSet<String>,
    #[serde(default)]
    system: bool,
}

pub(crate) enum Change {
    CreateUser(NewUser),
    CreateGroup,
    Lock(u32),
    Unlock(u32),
    DeleteUser(u32),
    DeleteGroup(u32),
}

impl Change {
    pub fn action(&self) -> &'static str {
        match self {
            Self::CreateUser(_) => "user_create",
            Self::CreateGroup => "group_create",
            Self::Lock(_) => "user_lock",
            Self::Unlock(_) => "user_unlock",
            Self::DeleteUser(_) => "user_delete",
            Self::DeleteGroup(_) => "group_delete",
        }
    }

    /// Re-read IDs and group membership under the mutation lock. A stale
    /// browser tab must not operate on a replacement account with the same name.
    pub async fn apply(&self, name: &str) -> Result<()> {
        ensure!(valid_name(name), "invalid or reserved account name");
        let current = tokio::task::spawn_blocking(inventory).await??;
        match self {
            Self::CreateUser(req) => {
                ensure!(valid_shell(&req.shell), "select an installed login shell");
                let mut options = vec!["--shell", req.shell.as_str()];
                if req.system {
                    options.extend(["--system", "--no-create-home"]);
                } else {
                    options.push("--create-home");
                }
                let default_home = format!("/home/{name}");
                let membership;
                if let Some(path) = &req.home {
                    check_home(path)?;
                    options.extend(["--home-dir", path.as_str()]);
                } else if !req.system {
                    check_home(&default_home)?;
                    options.extend(["--home-dir", default_home.as_str()]);
                }
                if !req.groups.is_empty() {
                    for group in &req.groups {
                        ensure!(
                            valid_name(group) && current.groups.iter().any(|g| g.name == *group),
                            "unknown supplementary group"
                        );
                    }
                    membership = req.groups.iter().cloned().collect::<Vec<_>>().join(",");
                    options.extend(["--groups", membership.as_str()]);
                }
                options.extend(["--", name]);
                run("useradd", &options).await
            }
            Self::CreateGroup => run("groupadd", &["--", name]).await,
            Self::DeleteGroup(gid) => {
                let group = current
                    .groups
                    .iter()
                    .find(|g| g.name == name && g.gid == *gid)
                    .context("group changed; refresh the list")?;
                ensure!(
                    !group.system && group.members.is_empty(),
                    "cannot delete a protected or non-empty group"
                );
                run("groupdel", &["--", name]).await
            }
            Self::Lock(uid) | Self::Unlock(uid) | Self::DeleteUser(uid) => {
                let user = current
                    .users
                    .iter()
                    .find(|u| u.name == name && u.uid == *uid)
                    .context("user changed; refresh the list")?;
                ensure!(!user.system, "cannot change a protected user");
                match self {
                    Self::Lock(_) if user.password == PasswordState::Unlocked => {
                        run("usermod", &["--lock", "--", name]).await
                    }
                    Self::Unlock(_) if user.password == PasswordState::Locked => {
                        run("usermod", &["--unlock", "--", name]).await
                    }
                    Self::DeleteUser(_) => run("userdel", &["--", name]).await,
                    _ => anyhow::bail!("password status changed or unavailable"),
                }
            }
        }
    }
}

async fn run(command: &str, args: &[&str]) -> Result<()> {
    let (ok, output) = run_host_timeout(command, args, 30).await?;
    ensure!(ok, "{command} failed: {output}");
    Ok(())
}
