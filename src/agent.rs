//! Master ↔ Agent mTLS federated execution protocol: per-node PKI ([`pki`]), remote
//! `armilore agent` mTLS RPC daemon ([`server`]), and Master RPC client ([`client`]).

pub mod client;
mod files;
pub mod pki;
pub mod server;

use crate::credentials::{PREFIX, Store};
use crate::state::AppState;
use anyhow::{Result, ensure};

pub(crate) fn default_endpoint(host: &str) -> String {
    if host.parse::<std::net::Ipv6Addr>().is_ok() {
        format!("https://[{host}]:18443")
    } else {
        format!("https://{host}:18443")
    }
}

pub fn seal(state: &AppState, id: i64, field: &str, value: &str) -> Result<String> {
    Store::Agent.seal(&state.layout, id, field, value)
}

pub fn unseal(state: &AppState, id: i64, field: &str, value: &str) -> Result<String> {
    unseal_at(&state.layout, id, field, value)
}

fn unseal_at(layout: &crate::config::Layout, id: i64, field: &str, value: &str) -> Result<String> {
    Store::Agent.open(layout, id, field, value)
}

/// Only sealed credentials from this installation can be carried across an
/// offline restore. A snapshot is never a source of enrollment credentials.
pub(crate) fn verify_current_binding(
    layout: &crate::config::Layout,
    id: i64,
    token: &str,
    hash: &str,
    key: &str,
    cert: &str,
) -> Result<()> {
    ensure!(
        token.starts_with(PREFIX) && key.starts_with(PREFIX),
        "node #{id} has unprotected credentials"
    );
    let plain = unseal_at(layout, id, "token", token)?;
    ensure!(
        !plain.is_empty() && crate::auth::sha256_hex(&plain) == hash,
        "node #{id} token mismatch"
    );
    let private = unseal_at(layout, id, "key", key)?;
    crate::tls::check_site_pair(cert, &private, &[])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::CatalogService;
    use crate::config::{Layout, PanelConfig};
    use crate::db::Database;
    use crate::telemetry::TelemetryService;
    use std::sync::{Arc, RwLock};

    #[tokio::test]
    async fn seal_and_unseal_enforce_aead_integrity_and_aad_binding() {
        let root =
            std::env::temp_dir().join(format!("armilore-seal-{}", uuid::Uuid::new_v4().simple()));
        let layout = Layout::new(&root);
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        let state = AppState {
            layout: layout.clone(),
            config: Arc::new(RwLock::new(PanelConfig::default())),
            db: db.clone(),
            telemetry: TelemetryService::new(db.clone()).expect("telemetry initialization"),
            catalog: CatalogService::new(&layout, db),
            listen_addr: ([127, 0, 0, 1], 18080).into(),
            panel_tls: None,
        };

        let sealed = seal(&state, 42, "token", "aagt_super_secret_token").unwrap();
        assert!(sealed.starts_with(PREFIX));
        assert_eq!(
            unseal(&state, 42, "token", &sealed).unwrap(),
            "aagt_super_secret_token"
        );
        // Wrong node_id or wrong field label MUST fail AEAD AAD check.
        assert!(unseal(&state, 99, "token", &sealed).is_err());
        assert!(unseal(&state, 42, "key", &sealed).is_err());
        // Tampered ciphertext MUST fail tag check.
        let mut tampered = sealed.clone();
        tampered.pop();
        tampered.push(if sealed.ends_with('0') { '1' } else { '0' });
        assert!(unseal(&state, 42, "token", &tampered).is_err());

        let _ = std::fs::remove_dir_all(&root);
    }
}
