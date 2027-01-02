//! Shared application state, cloned into every handler and background job.

use crate::catalog::CatalogService;
use crate::config::{Layout, PanelConfig};
use crate::db::Database;
use crate::telemetry::TelemetryService;
use std::net::SocketAddr;
use std::sync::{Arc, RwLock};

#[derive(Clone)]
pub struct AppState {
    pub layout: Layout,
    pub config: Arc<RwLock<PanelConfig>>,
    /// Running socket. An access settings change updates config before the next restart.
    pub listen_addr: SocketAddr,
    pub db: Database,
    pub telemetry: TelemetryService,
    pub catalog: CatalogService,
    /// Shared with the running HTTPS listener. The saved settings can differ until restart.
    pub panel_tls: Option<axum_server::tls_rustls::RustlsConfig>,
}

impl AppState {
    pub(crate) fn outbound_proxy(&self) -> anyhow::Result<String> {
        self.config
            .read()
            .map(|cfg| cfg.policy.proxy.clone())
            .map_err(|_| anyhow::anyhow!("config lock"))
    }
    /// Resolve at request time so access settings take effect between samples.
    pub fn resolved_host_ip(&self, host: &crate::telemetry::HostInfo) -> String {
        let config = self.config.read().unwrap_or_else(|err| err.into_inner());
        if !config.system_ip.is_empty() && crate::config::valid_system_ip(&config.system_ip) {
            config.system_ip.clone()
        } else {
            host.ip.clone()
        }
    }

    pub fn restart_required(&self, cfg: &PanelConfig) -> bool {
        cfg.listen.parse::<SocketAddr>().ok() != Some(self.listen_addr)
            || cfg.tls_enabled != self.panel_tls.is_some()
    }

    pub fn entrance(&self) -> String {
        self.config
            .read()
            .unwrap_or_else(|err| err.into_inner())
            .entrance
            .clone()
    }
}
