//! Import the existing local CLI logins once. Keep Docker's helpers in charge
//! of external secrets and never execute a helper while starting the panel.
use super::{Database, HUB, Layout, Request, address, valid_password, valid_username};
use crate::docker::{execute_cli, run_input};
use anyhow::{Context, Result, ensure};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD},
};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    env,
    fs::OpenOptions,
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::PathBuf,
};
use tokio::process::Command;

const IMPORTED: &str = "docker_registries_imported";
const HUB_LOGIN: &str = "https://index.docker.io/v1/";

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct DockerConfig {
    auths: BTreeMap<String, Value>,
    cred_helpers: BTreeMap<String, String>,
    creds_store: String,
}

fn read() -> Result<DockerConfig> {
    let path = env::var_os("DOCKER_CONFIG")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|home| home.join(".docker")))
        .context("Docker configuration directory unavailable")?
        .join("config.json");
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(DockerConfig::default()),
        other => other?,
    };
    const LIMIT: u64 = 4 * 1024 * 1024;
    ensure!(
        file.metadata()?.is_file(),
        "invalid Docker configuration file"
    );
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 <= LIMIT,
        "Docker configuration too large"
    );
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(DockerConfig::default());
    }
    Ok(serde_json::from_slice(&bytes)?)
}

// Older Docker configurations may include a scheme and a v1/v2 suffix.
fn endpoint(key: &str) -> Option<(String, &'static str)> {
    if key.trim() != key || key.chars().any(char::is_control) {
        return None;
    }
    let (target, protocol) = if let Some(target) = key.strip_prefix("http://") {
        (target, "http")
    } else {
        (key.strip_prefix("https://").unwrap_or(key), "https")
    };
    let host = target.trim_end_matches('/');
    let host = host
        .strip_suffix("/v1")
        .or_else(|| host.strip_suffix("/v2"))
        .unwrap_or(host);
    let host = address(host)?;
    let protocol = if host == HUB { "https" } else { protocol };
    Some((host, protocol))
}

fn basic(entry: &Value) -> Option<(String, String)> {
    let (user, secret) = if let Some(encoded) = entry["auth"].as_str().filter(|s| !s.is_empty()) {
        let bytes = STANDARD
            .decode(encoded)
            .or_else(|_| STANDARD_NO_PAD.decode(encoded))
            .ok()?;
        let value = std::str::from_utf8(&bytes).ok()?;
        let (user, password) = value.split_once(':')?;
        (user.to_owned(), password.trim_end_matches('\0').to_owned())
    } else {
        (
            entry["username"].as_str()?.to_owned(),
            entry["password"].as_str()?.to_owned(),
        )
    };
    (valid_username(&user) && valid_password(&secret)).then_some((user, secret))
}

fn entries(config: &DockerConfig) -> BTreeMap<String, Request> {
    let mut imports = BTreeMap::<String, Request>::new();
    for (key, entry) in config
        .auths
        .iter()
        .map(|(key, value)| (key, Some(value)))
        .chain(config.cred_helpers.keys().map(|key| (key, None)))
    {
        let Some((host, protocol)) = endpoint(key) else {
            continue;
        };
        // A helper or an identity token can leave an empty "auths" entry.
        // Import its address without copying a token into the username field.
        let (username, password) = entry.and_then(basic).unwrap_or_default();
        if imports.get(&host).is_some_and(|existing| {
            password.is_empty()
                || (!existing.password.is_empty() && key != HUB_LOGIN && key != &host)
        }) {
            continue;
        }
        let name = if host == HUB {
            "Docker Hub".to_owned()
        } else {
            host.chars().take(128).collect()
        };
        imports.insert(
            host.clone(),
            Request {
                id: None,
                name,
                download_url: host,
                protocol: protocol.to_owned(),
                auth_enabled: true,
                username,
                password,
            },
        );
    }
    imports
}

pub(crate) fn import_existing(db: &Database, layout: &Layout) -> Result<()> {
    if db.get_setting(IMPORTED)?.is_some() {
        return Ok(());
    }
    let imports = entries(&read()?);
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        for (host, request) in imports {
            let existing = tx.query_row(
                "SELECT id, name='Docker Hub' AND protocol='https' AND auth_enabled=0
                     AND last_checked_at IS NULL AND created_at=updated_at
                 FROM docker_registries WHERE download_url=?1",
                [&host],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?)),
            ).optional()?;
            match existing {
                Some((id, true)) if host == HUB => {
                    tx.execute(
                        "UPDATE docker_registries SET auth_enabled=1,username=?2,password_encrypted=?3
                         WHERE id=?1",
                        params![id, request.username, request.encrypted(layout,id)?],
                    )?;
                }
                None => request.insert(&tx, layout)?,
                _ => {}
            }
        }
        tx.execute(
            "INSERT INTO settings (key,value,updated_at) VALUES (?1,'1',unixepoch())",
            [IMPORTED],
        )?;
        Ok(tx.commit()?)
    })
}

fn cli_config() -> Result<DockerConfig> {
    let config = read().map_err(|_| anyhow::anyhow!("cannot read Docker configuration"))?;
    // Docker can continue after a decoding warning, then save an incomplete
    // config. Refuse to let it overwrite unrelated, malformed login records.
    for entry in config.auths.values() {
        ensure!(
            entry.is_object()
                && entry.get("auth").is_none_or(|value| {
                    value.as_str().is_some_and(|encoded| {
                        encoded.is_empty() || STANDARD.decode(encoded).is_ok()
                    })
                }),
            "invalid Docker login configuration"
        );
    }
    Ok(config)
}

pub(super) async fn login(host: &str, username: &str, password: &str) -> Result<()> {
    cli_config()?;
    let mut args = vec!["login", "--username", username, "--password-stdin"];
    if host != HUB {
        args.push(host);
    }
    run_input(&args, 30, 8192, password)
        .await
        .map_err(|_| anyhow::anyhow!("Docker login failed. Check the registry and credentials."))?;
    let key = if host == HUB { HUB_LOGIN } else { host };
    ensure!(
        cli_config()?.auths.contains_key(key),
        "Docker did not persist the registry login"
    );
    Ok(())
}

pub(super) async fn logout(host: &str) -> Result<()> {
    let config = cli_config()?;
    let matches = |key: &str| endpoint(key).is_some_and(|(address, _)| address == host);
    let mut keys = config
        .auths
        .keys()
        .chain(config.cred_helpers.keys())
        .filter(|key| matches(key))
        .map(String::as_str)
        .collect::<BTreeSet<_>>();
    if keys.is_empty() && !config.creds_store.is_empty() {
        keys.insert(if host == HUB { HUB_LOGIN } else { host });
    }
    for key in keys {
        let mut args = vec!["logout"];
        if key != HUB_LOGIN {
            args.push(key);
        }
        // The CLI can exit with code zero even if a credential helper fails.
        let output = execute_cli(Command::new("docker"), &args, 20, 8192, "", None)
            .await
            .map_err(|_| anyhow::anyhow!("Docker logout failed"))?;
        ensure!(
            output.err.trim().is_empty(),
            "Docker could not remove the registry login"
        );
    }
    ensure!(
        !cli_config()?.auths.keys().any(|key| matches(key)),
        "Docker registry login still present"
    );
    Ok(())
}
