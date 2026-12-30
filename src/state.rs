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
    pub fn restart_required(&self, cfg: &PanelConfig) -> bool {
        cfg.listen.parse::<SocketAddr>().ok() != Some(self.listen_addr)
            || cfg.tls_enabled != self.panel_tls.is_some()
    }

    pub fn entrance(&self) -> String {
        self.config
            .read()
            .map(|c| c.entrance.clone())
            .unwrap_or_else(|_| "armilore".to_string())
    }
}
