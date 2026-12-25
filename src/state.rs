//! Shared application state, cloned into every handler and background job.

use crate::catalog::CatalogService;
use crate::config::{Layout, PanelConfig};
use crate::db::Database;
use crate::telemetry::TelemetryService;
use std::sync::{Arc, RwLock};

#[derive(Clone)]
pub struct AppState {
    pub layout: Layout,
    pub config: Arc<RwLock<PanelConfig>>,
    pub db: Database,
    pub telemetry: TelemetryService,
    pub catalog: CatalogService,
    /// `serve --dev`: loopback HTTP with fixed credentials; app actions and site applies are
    /// simulated.
    pub dev_mode: bool,
    /// Whether this process actually serves HTTPS (TLS configured and not in dev mode).
    pub tls_active: bool,
    /// Linux outside dev mode: the file manager sees `/`, and the terminal, firewall and
    /// process tools are enabled.
    pub full_host_access: bool,
}

impl AppState {
    pub fn entrance(&self) -> String {
        self.config
            .read()
            .map(|c| c.entrance.clone())
            .unwrap_or_else(|_| "armilore".to_string())
    }
}
