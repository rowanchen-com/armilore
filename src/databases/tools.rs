//! Resolve executables against the selected protocol. Pin the verified Docker ID for
//! an operation so a name reused after a restart cannot redirect subsequent commands.
use super::{Connection, ProfileCreds, bindings, diagnostics};
use crate::{
    catalog::{AppPackage, CatalogService, InstalledAppConfig, deployment::container},
    docker, ops,
};
use anyhow::{Context, Result, bail, ensure};
use std::{
    io,
    net::IpAddr,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    process::Command,
};
use tokio::sync::OnceCell;

pub(super) struct Client {
    target: Target,
    running: OnceCell<Running>,
}

enum Target {
    Instance(Service),
    Profile(CatalogService),
}

struct Service {
    name: String,
    instance: String,
    client: String,
    bind: IpAddr,
}

struct Running {
    id: String,
    client: String,
    internal: bool,
}

impl Service {
    fn new(cfg: &InstalledAppConfig, client: &str) -> Result<Self> {
        let name = container::name(&cfg.instance_name, &cfg.advanced);
        ensure!(
            cfg.deployment == "container"
                && docker::project_name(&cfg.instance_name)
                && docker::valid_name(&name),
            "invalid database container"
        );
        Ok(Self {
            name,
            instance: cfg.instance_name.clone(),
            client: client.to_owned(),
            bind: bindings::instance_bind(&cfg.advanced)?,
        })
    }

    async fn running(&self, internal: bool) -> Result<Running> {
        let live = container::inspect(&self.name, &self.instance)
            .await?
            .context("database container is missing")?;
        ensure!(
            live.status == "running",
            "database container is not running"
        );
        Ok(Running {
            id: live.container_id,
            client: self.client.clone(),
            internal,
        })
    }
}

impl Running {
    // Loopback inside a container belongs to that container. Check the published
    // endpoint before using it as a local profile or sending Redis AUTH.
    async fn verify_port(&self, bind: IpAddr, port: i64) -> Result<()> {
        let target = match self.client.as_str() {
            "mysql" | "mariadb" => "3306/tcp",
            "postgres" => "5432/tcp",
            "redis" => "6379/tcp",
            "mongodb" => "27017/tcp",
            _ => bail!("unsupported database protocol"),
        };
        let mut command = tokio::process::Command::new("docker");
        command.args(["port", &self.id, target]);
        let published = ops::bounded_output(&mut command, 4).await?;
        // Docker CLI versions can print IPv6 with or without brackets.
        ensure!(
            published.lines().any(|row| {
                row.rsplit_once(':').is_some_and(|(address, value)| {
                    address.trim_matches(['[', ']']).parse::<IpAddr>().ok() == Some(bind)
                        && value.parse::<i64>().ok() == Some(port)
                })
            }),
            "database port mapping changed"
        );
        Ok(())
    }
}

impl Client {
    pub(super) fn profile(catalog: &CatalogService) -> Self {
        Self {
            target: Target::Profile(catalog.clone()),
            running: OnceCell::new(),
        }
    }

    pub(super) fn instance(cfg: &InstalledAppConfig, client: &str) -> Result<Self> {
        Ok(Self {
            target: Target::Instance(Service::new(cfg, client)?),
            running: OnceCell::new(),
        })
    }

    async fn borrow(&self, catalog: &CatalogService, connection: &Connection) -> Result<&Running> {
        let engine = &connection.engine;
        let local = bindings::loopback(&connection.host);
        let port = local.then_some(connection.port);
        self.running
            .get_or_try_init(|| async {
                let catalog = catalog.clone();
                let protocol = engine.clone();
                let address = connection.host.clone();
                let services = tokio::task::spawn_blocking(move || {
                    let mut services = Vec::new();
                    for item in catalog.list_installed_instances()? {
                        if item.deployment != "container"
                            || !item.capabilities.iter().any(|c| {
                                c == if protocol == "mongodb" {
                                    "database.mongo"
                                } else {
                                    "database.sql"
                                }
                            })
                            || port.is_some_and(|p| item.port.parse::<i64>().ok() != Some(p))
                        {
                            continue;
                        }
                        let Ok(pkg) =
                            catalog.installed_package(&item.package, "container", item.install_id)
                        else {
                            continue;
                        };
                        if protocol != "mongodb"
                            && diagnostics::instance_engine(&pkg) != Some(protocol.as_str())
                        {
                            continue;
                        }
                        let Ok(Some(cfg)) = catalog.load_installed_config(item.install_id) else {
                            continue;
                        };
                        if cfg.id == item.package
                            && cfg.instance_name == item.name
                            && cfg.installed_at == item.installed_at
                        {
                            if local {
                                let actual = bindings::instance_host(&cfg.advanced)?;
                                let matches = if address.eq_ignore_ascii_case("localhost") {
                                    actual == "127.0.0.1" || actual == "::1"
                                } else {
                                    address
                                        .parse::<IpAddr>()
                                        .is_ok_and(|ip| ip.to_string() == actual)
                                };
                                if !matches {
                                    continue;
                                }
                            }
                            services.push(if protocol == "mongodb" {
                                Service::new(&cfg, "mongodb")?
                            } else {
                                Self::sql_service(&cfg, &pkg)?
                            });
                        }
                    }
                    Ok::<_, anyhow::Error>(services)
                })
                .await??;
                for service in services {
                    if let Ok(running) = service.running(port.is_some()).await {
                        if let Some(port) = port {
                            running.verify_port(service.bind, port).await?;
                        }
                        return Ok(running);
                    }
                }
                // Alert sampling treats a missing client as a gap, not a failed SQL probe.
                Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    format!(
                        "no {engine} client or compatible running database container available"
                    ),
                )
                .into())
            })
            .await
    }

    fn sql_service(cfg: &InstalledAppConfig, pkg: &AppPackage) -> Result<Service> {
        Service::new(
            cfg,
            &pkg.inventory.as_ref().context("missing SQL client")?.client,
        )
    }
}

// Keep the original path for distribution wrappers that dispatch on argv[0].
fn host_tool(program: &str) -> Option<PathBuf> {
    fn trusted(path: &Path) -> bool {
        path.ancestors().all(|part| {
            part.symlink_metadata().is_ok_and(|m| {
                m.uid() == 0
                    && m.mode() & 0o022 == 0
                    && if part == path {
                        m.is_file() && m.mode() & 0o111 != 0
                    } else {
                        m.is_dir()
                    }
            })
        })
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .filter_map(|dir| dir.canonicalize().ok())
        .map(|dir| dir.join(program))
        .find(|bin| {
            bin.ancestors().skip(1).all(|p| {
                p.symlink_metadata()
                    .is_ok_and(|m| m.is_dir() && m.uid() == 0 && m.mode() & 0o022 == 0)
            }) && bin.canonicalize().is_ok_and(|p| trusted(&p))
        })
}

fn executable<'a>(client: &str, program: &'a str) -> &'a str {
    match (client, program) {
        ("mariadb", "mysql") => "mariadb",
        ("mariadb", "mysqldump") => "mariadb-dump",
        _ => program,
    }
}

impl ProfileCreds {
    pub(super) async fn check_instance_endpoint(&self) -> Result<()> {
        if let Target::Instance(service) = &self.client.target {
            let running = self
                .client
                .running
                .get_or_try_init(|| service.running(true))
                .await?;
            running
                .verify_port(service.bind, self.connection.port)
                .await?;
        }
        Ok(())
    }

    pub(super) async fn instance_container(&self) -> Result<&str> {
        self.check_instance_endpoint().await?;
        Ok(&self
            .client
            .running
            .get()
            .context("local instance required")?
            .id)
    }

    /// A remote connection may borrow matching tools without changing its host.
    pub(super) async fn mongo_command(
        &self,
        program: &str,
    ) -> Result<(tokio::process::Command, String, String)> {
        ensure!(
            self.connection.engine == "mongodb"
                && matches!(program, "mongosh" | "mongodump" | "mongorestore"),
            "MongoDB client required"
        );
        let remote = || {
            (
                self.connection.host.clone(),
                self.connection.port.to_string(),
            )
        };
        let client = match &self.client.target {
            Target::Instance(_) => {
                self.check_instance_endpoint().await?;
                self.client
                    .running
                    .get()
                    .context("missing database container")?
            }
            Target::Profile(catalog) => {
                if let Some(bin) = host_tool(program) {
                    let (host, port) = remote();
                    let mut cmd = if program == "mongosh" {
                        tokio::process::Command::new(bin)
                    } else {
                        let mut cmd = tokio::process::Command::new("/bin/sh");
                        cmd.args(["-ec", super::mongo::WRAPPER, "mongo"]).arg(bin);
                        cmd
                    };
                    cmd.env_remove("MONGODB_URI");
                    return Ok((cmd, host, port));
                }
                self.client.borrow(catalog, &self.connection).await?
            }
        };
        let mut command = tokio::process::Command::new("docker");
        command.args(["exec", "-i", &client.id]);
        if program != "mongosh" {
            command.args(["sh", "-ec", super::mongo::WRAPPER, "mongo"]);
        }
        command.arg(program);
        let (host, port) = if client.internal {
            ("127.0.0.1".into(), "27017".into())
        } else {
            remote()
        };
        Ok((command, host, port))
    }

    pub(crate) async fn sql_command(&self, program: &str) -> Result<Command> {
        self.command(program, false).await
    }

    pub(crate) async fn sql_version_command(&self, program: &str) -> Result<Command> {
        self.command(program, true).await
    }

    async fn command(&self, program: &str, version: bool) -> Result<Command> {
        let engine = self.connection.engine.as_str();
        let secret = match (engine, program) {
            ("mysql", "mysql" | "mysqldump") => "MYSQL_PWD",
            ("postgres", "psql" | "pg_dump" | "pg_restore" | "pg_dumpall" | "pg_repack") => {
                "PGPASSWORD"
            }
            _ => bail!("unsupported SQL client"),
        };
        let mut host = None;
        let running = match &self.client.target {
            Target::Instance(service) => Some(
                self.client
                    .running
                    .get_or_try_init(|| service.running(true))
                    .await?,
            ),
            Target::Profile(catalog) => {
                let local = bindings::loopback(&self.connection.host);
                host = host_tool(program).or_else(|| {
                    if engine == "mysql" {
                        host_tool(executable("mariadb", program))
                    } else {
                        None
                    }
                });
                if !local && host.is_some() {
                    None
                } else {
                    match self.client.borrow(catalog, &self.connection).await {
                        Ok(client) => Some(client),
                        Err(_) if local && host.is_some() => None,
                        Err(err) => return Err(err),
                    }
                }
            }
        };
        let mut command = if let Some(server) = running {
            let mut cmd = Command::new("docker");
            cmd.args(["exec", "-i"]);
            if !version {
                // -e NAME copies from the docker process environment, keeping the
                // password out of both docker and sql client argument vectors.
                cmd.args(["-e", secret]);
                if engine == "postgres" {
                    for key in [
                        "PGCLIENTENCODING",
                        "PGHOSTADDR",
                        "PGSERVICE",
                        "PGPASSFILE",
                        "PGOPTIONS",
                    ] {
                        cmd.args(["-e", key]);
                    }
                }
            }
            cmd.arg(&server.id).arg(executable(&server.client, program));
            cmd
        } else {
            Command::new(host.ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::NotFound,
                    "no local SQL client available for this address",
                )
            })?)
        };
        command.env_remove("MYSQL_PWD").env_remove("PGPASSWORD");
        if version {
            command.arg("--version");
        } else {
            command.args(
                self.connection
                    .sql_args(running.is_some_and(|s| s.internal)),
            );
            command.env(secret, &self.password);
            if engine == "postgres" {
                command
                    .env_remove("PGHOSTADDR")
                    .env_remove("PGSERVICE")
                    .env_remove("PGOPTIONS")
                    .env("PGPASSFILE", "/dev/null")
                    .env("PGCLIENTENCODING", "UTF8");
            }
        }
        Ok(command)
    }
}
