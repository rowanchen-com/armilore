//! Website engines are installed capabilities. A deployment, its binary, paths
//! and health check must always refer to the same installation.
use super::nginx::NginxPaths;
use crate::{
    catalog::{probe, web},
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
    unit: Option<String>,
    status: Status,
    fastcgi_ready: bool,
}

impl Engine {
    pub fn ready(&self) -> bool {
        self.status == Status::Running
    }

    async fn check(&mut self, paths: &NginxPaths, unit: Option<&str>) {
        if !paths.present() || !paths.enabled.is_dir() || !paths.available.is_dir() {
            return;
        }
        self.fastcgi_ready = paths
            .fastcgi_params
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0);
        let Some(unit) = unit else { return };
        self.status = match probe::unit_state(unit).await.as_ref().map(|s| s.as_deref()) {
            Ok(Some("active")) => Status::Running,
            Ok(Some("inactive" | "failed")) => Status::Stopped,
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
    let matches = web::providers(state, Some(package))?;
    match matches.as_slice() {
        [provider] => {
            ensure!(
                install_id == provider.id,
                "website is bound to another installation of {package}"
            );
            NginxPaths::managed(&state.layout.root, provider)
        }
        [] => anyhow::bail!("no compatible installed web server for {package}"),
        _ => anyhow::bail!("ambiguous web server installation: {package}"),
    }
}

async fn inspect(state: &AppState, package: Option<String>) -> Result<Vec<Engine>> {
    let copy = state.clone();
    let providers =
        tokio::task::spawn_blocking(move || web::providers(&copy, package.as_deref())).await??;
    let mut engines = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for provider in providers {
        ensure!(
            seen.insert(provider.package.clone()),
            "ambiguous web server installation: {}",
            provider.package
        );
        let mut engine = Engine {
            binding: Binding {
                package: provider.package.clone(),
                install_id: provider.id,
            },
            name: provider.name.clone(),
            version: provider.version.clone(),
            unit: provider
                .unit
                .as_ref()
                .map(|unit| format!("{}.service", unit.trim_end_matches(".service"))),
            status: Status::Incomplete,
            fastcgi_ready: false,
        };
        if let Ok(paths) = NginxPaths::managed(&state.layout.root, &provider) {
            engine.check(&paths, provider.unit.as_deref()).await;
        }
        engines.push(engine);
    }
    Ok(engines)
}

pub(crate) async fn inventory(state: &AppState) -> Result<serde_json::Value> {
    let mut providers = inspect(state, None).await?;
    providers.sort_by_key(|engine| !engine.ready());
    Ok(serde_json::json!({
        "sites_dir":state.layout.sites_dir,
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
    let mut engines = inspect(state, package).await?;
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
            anyhow::bail!("web server installation or its service definition is incomplete")
        }
        Status::Unknown => anyhow::bail!("cannot verify the web server's running state"),
    }
}
