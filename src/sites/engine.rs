//! Website engines are installed capabilities. A deployment, its container, paths
//! and health check must always refer to the same installation.
use super::nginx::NginxPaths;
use crate::{
    catalog::{deployment::container, web},
    state::AppState,
};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Status {
    Incomplete,
    Stopped,
    Unknown,
    Running,
}

#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct Binding {
    pub package: String,
    pub install_id: i64,
}

#[derive(Serialize)]
pub(crate) struct Engine {
    #[serde(flatten)]
    pub binding: Binding,
    name: String,
    version: String,
    container_name: String,
    instance_name: String,
    capabilities: Vec<String>,
    http_port: u16,
    https_port: u16,
    bind_host: std::net::IpAddr,
    site_dir: std::path::PathBuf,
    status: Status,
    fastcgi_ready: bool,
}

impl Engine {
    pub fn ready(&self) -> bool {
        self.status == Status::Running
    }

    async fn check(&mut self, paths: &NginxPaths) {
        if !paths.present() {
            return;
        }
        self.fastcgi_ready = paths
            .fastcgi_params
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0);
        self.status = match container::inspect(&self.container_name, &self.instance_name).await {
            Ok(Some(live)) if live.status == "running" => Status::Running,
            Ok(Some(live)) if matches!(live.status.as_str(), "exited" | "created") => {
                Status::Stopped
            }
            Ok(None) => Status::Incomplete,
            _ => Status::Unknown,
        };
    }
}

pub(crate) fn managed_paths(
    state: &AppState,
    package: &str,
    install_id: i64,
) -> Result<NginxPaths> {
    let matches = web::providers(state, Some(package), Some(install_id))?;
    let provider = matches
        .iter()
        .find(|p| p.id == install_id)
        .ok_or_else(|| anyhow::anyhow!("no compatible installation of {package}"))?;
    NginxPaths::managed(&state.layout.root, provider)
}

async fn inspect(
    state: &AppState,
    package: Option<String>,
    install: Option<i64>,
) -> Result<Vec<Engine>> {
    let copy = state.clone();
    let providers =
        tokio::task::spawn_blocking(move || web::providers(&copy, package.as_deref(), install))
            .await??;
    use futures_util::{StreamExt, stream};
    let root = &state.layout.root;
    let engines = stream::iter(providers)
        .map(|provider| async move {
            let mut engine = Engine {
                binding: Binding {
                    package: provider.package.clone(),
                    install_id: provider.id,
                },
                name: provider.name.clone(),
                version: provider.version.clone(),
                container_name: provider.container_name.clone(),
                instance_name: provider.instance_name.clone(),
                capabilities: provider.capabilities.clone(),
                http_port: provider.listeners.http_port,
                https_port: provider.listeners.https_port,
                bind_host: provider.listeners.bind_host,
                site_dir: provider.site_dir.clone(),
                status: Status::Incomplete,
                fastcgi_ready: false,
            };
            if let Ok(paths) = NginxPaths::managed(root, &provider) {
                engine.check(&paths).await;
            }
            engine
        })
        .buffered(6)
        .collect()
        .await;
    Ok(engines)
}

pub(crate) async fn inventory(state: &AppState) -> Result<serde_json::Value> {
    let mut providers = inspect(state, None, None).await?;
    providers.sort_by_key(|engine| !engine.ready());
    Ok(serde_json::json!({
        "sites_dir":providers.first().map(|p| &p.site_dir).unwrap_or(&state.layout.sites_dir),
        "providers":providers,
    }))
}

/// A batch freezes the chosen instance before queuing. A client which has no
/// explicit choice may use a single installation, never an arbitrary first row.
pub(crate) async fn require_running(
    state: &AppState,
    kind: &str,
    expected: Option<&Binding>,
) -> Result<Binding> {
    if let Some(binding) = expected {
        ensure!(
            crate::catalog::valid_app_id(&binding.package),
            "invalid web server package"
        );
    }
    let package = expected.map(|b| b.package.clone());
    let mut engines = inspect(state, package, expected.map(|b| b.install_id)).await?;
    ensure!(engines.len() <= 1, "select an installed web server");
    let engine = engines
        .pop()
        .ok_or_else(|| anyhow::anyhow!("install a managed web server first"))?;
    ensure!(
        expected.is_none_or(|b| b.install_id == engine.binding.install_id),
        "selected web server changed; reopen the form"
    );
    match engine.status {
        Status::Running => {
            ensure!(
                kind != "php" || engine.fastcgi_ready,
                "missing FastCGI parameters in the web server installation"
            );
            Ok(engine.binding)
        }
        Status::Stopped => anyhow::bail!("start the installed web server first"),
        Status::Incomplete => {
            anyhow::bail!("web container or its configuration is missing")
        }
        Status::Unknown => anyhow::bail!("cannot verify the web server's running state"),
    }
}

/// Only accept an installed provider ID. Never accept a command or container name from the UI.
pub(crate) async fn control(state: &AppState, id: i64, action: &str) -> Result<()> {
    use anyhow::Context;
    let package: String = state.db.with_conn(|db| {
        Ok(db.query_row(
            "SELECT package FROM app_installs WHERE id=?1 AND deployment='container'",
            [id],
            |row| row.get(0),
        )?)
    })?;
    let _app = crate::ops::lock_resource(&format!("app:{package}")).await;
    let _locks = crate::catalog::instances::deployment_locks(None, true).await;
    let paths = managed_paths(state, &package, id)?;
    let live = container::inspect(&paths.container_name, &paths.instance_name)
        .await?
        .context("missing web container")?;
    match action {
        "reload" => super::apply::reload_engine(state, &package, id, &paths).await?,
        "start" | "stop" | "restart" => {
            if action == "restart" && live.status == "running" {
                super::apply::check_provider_sites(state, &package, id).await?;
            }
            let mut cmd = tokio::process::Command::new("docker");
            cmd.args([action, &live.container_id])
                .kill_on_drop(true)
                .stdin(std::process::Stdio::null());
            let output = tokio::time::timeout(std::time::Duration::from_secs(45), cmd.output())
                .await
                .context("web container operation timed out")??;
            ensure!(output.status.success(), "web container operation failed");
            let current = container::inspect(&paths.container_name, &paths.instance_name)
                .await?
                .context("missing web container")?;
            ensure!(
                current.container_id == live.container_id
                    && if action == "stop" {
                        current.status == "exited"
                    } else {
                        current.status == "running"
                    },
                "web container did not reach expected state"
            );
            if action != "stop" {
                super::apply::check_provider_sites(state, &package, id).await?;
            }
        }
        _ => anyhow::bail!("unsupported web engine action"),
    }
    Ok(())
}
