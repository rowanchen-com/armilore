//! Keep initialization credentials and live access in sync. The instance
//! lifecycle and the endpoint are already locked by Server.
use super::Server;
use crate::{
    catalog::{InstalledAppConfig, deployment::container, rebuild},
    databases::{ProfileCreds, bindings, mongo, redis, run_mysql, run_psql},
    ops,
    sites::defaults::{open_root, pinned},
    state::AppState,
};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::params;
use std::{
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
    process::Stdio,
    time::Duration,
};

fn compose_secret(value: &str) -> bool {
    (12..=100).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_!@%+=.:-".contains(&b))
}
async fn recreate(state: &AppState, cfg: &InstalledAppConfig) -> Result<()> {
    let dir = Path::new(&cfg.install_dir);
    let mut cmd = tokio::process::Command::new("docker");
    cmd.env_clear()
        .env(
            "PATH",
            "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        )
        .env("ARMILORE_ROOT", &state.layout.root)
        .env("ARMILORE_INSTANCE_NAME", &cfg.instance_name)
        .env(
            "ARMILORE_CONTAINER_NAME",
            container::name(&cfg.instance_name, &cfg.advanced),
        )
        .args([
            "compose",
            "-p",
            &format!("armilore-{}", cfg.instance_name),
            "--project-directory",
        ])
        .arg(dir)
        .arg("--env-file")
        .arg(dir.join(".env"))
        .arg("-f")
        .arg(dir.join("docker-compose.yml"));
    let extra = dir.join("docker-compose.override.yml");
    if extra.try_exists()? {
        cmd.arg("-f").arg(extra);
    }
    cmd.args([
        "up",
        "-d",
        "--wait",
        "--wait-timeout",
        "75",
        "--force-recreate",
        "--no-build",
        "--pull",
        "never",
    ])
    .kill_on_drop(true)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    ensure!(
        tokio::time::timeout(Duration::from_secs(110), cmd.status())
            .await??
            .success(),
        "could not apply database container settings"
    );
    Ok(())
}

async fn change(p: &ProfileCreds, value: &str, local: bool) -> Result<()> {
    ensure!(compose_secret(value), "invalid new database password");
    match p.connection.engine.as_str() {
        "mysql" => {
            let users = if local {
                let hosts = run_mysql(
                    p,
                    "SELECT Host FROM mysql.user WHERE User='root' AND Host IN ('localhost','%');",
                )
                .await?;
                let rows = hosts
                    .lines()
                    .filter(|h| matches!(*h, "localhost" | "%"))
                    .map(|h| format!("'root'@'{h}' IDENTIFIED BY '{value}'"))
                    .collect::<Vec<_>>();
                ensure!(!rows.is_empty(), "root account missing");
                rows.join(", ")
            } else {
                format!("CURRENT_USER() IDENTIFIED BY '{value}'")
            };
            run_mysql(p, &format!("ALTER USER {users};")).await?;
        }
        "postgres" => {
            run_psql(p, &format!("ALTER ROLE CURRENT_USER PASSWORD '{value}';")).await?;
        }
        "mongodb" => mongo::password(p, value).await?,
        "redis" if !local => redis::rotate(p, value).await?,
        _ => bail!("unsupported database protocol"),
    }
    Ok(())
}

impl Server {
    pub(super) async fn rotate(&self, state: &AppState, value: &str) -> Result<()> {
        let p = &self.p;
        ensure!(
            compose_secret(value) && value != p.password,
            "enter a different 12–100 character password"
        );
        let _sql = ops::try_lock_resource("database").context("database is busy")?;
        let Some(cfg) = &self.local else {
            ensure!(
                bindings::local_packages(&state.db, &p.connection)?.is_empty(),
                "rotate this password on the local instance"
            );
            let save = |before: &str, after: &str| {
                state.db.with_conn(|db| {
                    ensure!(db.execute("UPDATE database_profiles SET password=?1 WHERE name=?2 AND created_at=?3 AND password=?4", params![after, self.name, p.created_at, before])? == 1, "connection changed");
                    Ok(())
                })
            };
            save(&p.password, value)?;
            if let Err(err) = change(p, value, false).await {
                save(value, &p.password)?;
                return Err(err);
            }
            return Ok(());
        };
        let _docker = ops::try_lock_resource("docker").context("container operation pending")?;
        let plan = rebuild::review(state, cfg.install_id).await?;
        let cid = p.instance_container().await?;
        ensure!(
            !plan.external && plan.container_id.as_deref() == Some(cid),
            "resolve external changes before password rotation"
        );
        let dir = open_root(
            &state.layout.docker_dir.join("apps"),
            Path::new(&cfg.install_dir),
        )?;
        let env = pinned(&dir).join(".env");
        let file = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&env)?;
        let meta = file.metadata()?;
        ensure!(
            meta.is_file() && meta.nlink() == 1 && meta.uid() == 0 && meta.mode() & 0o077 == 0,
            "unsafe environment file"
        );
        let mut original = String::new();
        file.take(65537).read_to_string(&mut original)?;
        ensure!(original.len() <= 65536, "environment file too large");
        let engine = p.connection.engine.as_str();
        let keys: &[&str] = match engine {
            "mysql" => &["MYSQL_ROOT_PASSWORD", "MARIADB_ROOT_PASSWORD"],
            "postgres" => &["POSTGRES_PASSWORD"],
            "redis" => &["REDIS_PASSWORD"],
            "mongodb" => &["MONGO_INITDB_ROOT_PASSWORD"],
            _ => bail!("unsupported database protocol"),
        };
        let mut data = String::new();
        let mut found = false;
        for line in original.lines() {
            if let Some((key, secret)) = line.split_once('=')
                && keys.contains(&key)
            {
                ensure!(
                    !found && secret == p.password,
                    "inconsistent database settings"
                );
                data.push_str(&format!("{key}={value}"));
                found = true;
            } else {
                data.push_str(line);
            }
            data.push('\n');
        }
        ensure!(found, "missing initialization credential");
        let mut backup = ops::FileBackup::capture_optional(&[&env])?;
        ensure!(
            backup.matches_original(&env, original.as_bytes()),
            "environment changed"
        );
        // New installations must not acquire an extra plaintext copy in SQLite.
        let mut params = cfg.params.clone();
        let mut persist = false;
        for key in ["password", "root_password"] {
            if let Some(old) = params.get_mut(key)
                && !old.is_empty()
            {
                ensure!(*old == p.password, "credential conflict");
                *old = value.to_owned();
                persist = true;
            }
        }
        let store = |data: &std::collections::BTreeMap<String, String>| {
            state.db.with_conn(|c| {
                ensure!(
                    c.execute(
                        "UPDATE app_installs SET params_json=?1 WHERE id=?2 AND installed_at=?3",
                        params![
                            serde_json::to_string(data)?,
                            cfg.install_id,
                            cfg.installed_at
                        ]
                    )? == 1,
                    "installation changed"
                );
                Ok(())
            })
        };
        backup.apply_writes(&[(&env, data.as_bytes())])?;
        if persist && let Err(e) = store(&params) {
            backup.rollback()?;
            return Err(e);
        }
        let result = if engine == "redis" {
            recreate(state, cfg).await
        } else {
            change(p, value, true).await
        };
        if let Err(e) = result {
            backup.rollback()?;
            if persist {
                store(&cfg.params)?;
            }
            if engine == "redis" {
                recreate(state, cfg)
                    .await
                    .context("failed to restore the previous container")?;
            }
            return Err(e);
        }
        Ok(())
    }
}
