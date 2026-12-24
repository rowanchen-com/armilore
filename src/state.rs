use crate::config::{Layout, PanelConfig};
use crate::db::Database;
use crate::store::CatalogService;
use crate::telemetry::TelemetryService;
use std::sync::{Arc, RwLock};

#[derive(Clone)]
#[allow(dead_code)]
pub struct AppState {
    pub layout: Layout,
    pub config: Arc<RwLock<PanelConfig>>,
    pub db: Database,
    pub telemetry: TelemetryService,
    pub catalog: CatalogService,
    pub dev_mode: bool,
    pub tls_active: bool,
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
