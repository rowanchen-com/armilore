//! Session-only operations. Re-read the selected installation/profile and
//! acquire both its lifecycle lock and endpoint lock before making changes.
mod credentials;
mod engine;

use super::{
    ProfileCreds, bindings, diagnostics, mongo,
    target::{self, ProfileTargetRequest},
};
use crate::{
    catalog::{InstalledAppConfig, deployment::container},
    ops,
    state::AppState,
};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::OwnedMutexGuard;

#[derive(Deserialize)]
#[serde(untagged)]
enum Selection {
    Instance { instance: i64, installed_at: i64 },
    Saved(ProfileTargetRequest),
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    target: Selection,
    operation: Operation,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Operation {
    Info,
    Reveal,
    Password {
        password: String,
        confirmation: String,
    },
    Stats,
    Redis {
        db: u16,
        command: String,
    },
    Roles,
    Role {
        user: String,
        oid: u32,
        superuser: bool,
        createdb: bool,
        confirmation: String,
    },
    Hba,
    SaveHba {
        revision: String,
        content: String,
    },
    Slow,
    ClearSlow {
        revision: String,
    },
    Mongo {
        change: mongo::Change,
    },
}

pub(super) struct Server {
    pub(super) p: ProfileCreds,
    pub(super) name: String,
    pub(super) local: Option<InstalledAppConfig>,
    _guards: Vec<OwnedMutexGuard<()>>,
}
impl Server {
    fn load(state: &AppState, selection: &Selection) -> Result<Self> {
        let _sql = ops::try_lock_resource("database").context("database is busy")?;
        let mut guards = vec![];
        let (p, name, local) = match selection {
            Selection::Saved(request) => {
                ensure!(
                    request.expected_created_at.is_some(),
                    "refresh connection profile"
                );
                let p = request.load(state)?;
                for package in bindings::local_packages(&state.db, &p.connection)? {
                    guards.push(
                        ops::try_lock_resource(&format!("app:{package}"))
                            .context("application busy")?,
                    );
                }
                (p, request.profile.clone(), None)
            }
            Selection::Instance {
                instance,
                installed_at,
            } => {
                let package = target::instance_id(state, *instance)?;
                guards.push(
                    ops::try_lock_resource(&format!("app:{package}"))
                        .context("application busy")?,
                );
                let pkg = target::instance_package(state, &package, *instance)?;
                let cfg = state
                    .catalog
                    .load_installed_config(*instance)?
                    .context("instance removed")?;
                ensure!(
                    cfg.id == package
                        && cfg.installed_at == *installed_at
                        && cfg.deployment == "container",
                    "instance changed"
                );
                let protocol = if pkg.capabilities.iter().any(|c| c == "database.mongo") {
                    "mongodb"
                } else if pkg.capabilities.iter().any(|c| c == "database.redis") {
                    "redis"
                } else if diagnostics::instance_engine(&pkg).is_some() {
                    pkg.inventory
                        .as_ref()
                        .context("missing SQL inventory")?
                        .client
                        .as_str()
                } else {
                    bail!("unsupported database protocol")
                };
                (
                    target::credentials(&cfg, protocol)?,
                    cfg.instance_name.clone(),
                    Some(cfg),
                )
            }
        };
        guards.push(bindings::exclusive(&p.connection.host, p.connection.port)?);
        Ok(Self {
            p,
            name,
            local,
            _guards: guards,
        })
    }
    fn info(&self) -> Value {
        let c = &self.p.connection;
        let port = match c.engine.as_str() {
            "mysql" => 3306,
            "postgres" => 5432,
            "mongodb" => 27017,
            "redis" => 6379,
            _ => 0,
        };
        json!({"connection":c,"name":self.name,"container":self.local.as_ref().map(|cfg|container::name(&cfg.instance_name,&cfg.advanced)),"internal_port":port})
    }
}
impl Request {
    fn audit_action(&self) -> &'static str {
        match &self.operation {
            Operation::Info => "connection.info",
            Operation::Reveal => "connection.reveal",
            Operation::Password { .. } => "connection.password",
            Operation::Stats => "engine.stats",
            Operation::Redis { .. } => "redis.cli",
            Operation::Roles => "postgres.roles",
            Operation::Role { .. } => "postgres.role",
            Operation::Hba => "postgres.hba",
            Operation::SaveHba { .. } => "postgres.save_hba",
            Operation::Slow => "sql.slow",
            Operation::ClearSlow { .. } => "sql.clear_slow",
            Operation::Mongo { change } => change.audit(),
        }
    }

    pub(crate) async fn run(self, state: &AppState, actor: &str, ip: &str) -> Result<Value> {
        let audit = self.audit_action();
        let server = Server::load(state, &self.target)?;
        let p = &server.p;
        let name = &server.name;
        state
            .db
            .try_log_operation("database", audit, name, actor, ip, "started")?;
        let result = async {
            Ok::<_, anyhow::Error>(match self.operation {
                Operation::Info => server.info(),
                Operation::Reveal => json!({"password":p.password}),
                Operation::Password {
                    password,
                    confirmation,
                } => {
                    ensure!(confirmation == *name, "confirm connection name");
                    server.rotate(state, &password).await?;
                    json!(true)
                }
                Operation::Stats => engine::stats(p).await?,
                Operation::Redis { db, command } => engine::redis_command(p, db, &command).await?,
                Operation::Roles => engine::roles(p).await?,
                Operation::Role {
                    user,
                    oid,
                    superuser,
                    createdb,
                    confirmation,
                } => {
                    ensure!(confirmation == user, "confirm role name");
                    engine::role(state, p, &user, oid, superuser, createdb).await?;
                    json!(true)
                }
                Operation::Hba => engine::hba(p, None).await?,
                Operation::SaveHba { revision, content } => {
                    engine::hba(p, Some((revision, content))).await?
                }
                Operation::Slow => engine::slow(p, None).await?,
                Operation::ClearSlow { revision } => engine::slow(p, Some(revision)).await?,
                Operation::Mongo { change } => change.run(state, &server).await?,
            })
        }
        .await;
        state.db.log_operation(
            "database",
            audit,
            name,
            actor,
            ip,
            if result.is_ok() { "success" } else { "failed" },
        );
        result
    }
}
