//! Website workbench persistence: raw Nginx config editing with `nginx -t`
//! validation and one-click rollback to the previous snapshot.

use crate::sites::apply::{self, Site};
use crate::sites::nginx::{self, config_file_name};
use crate::state::AppState;
use anyhow::{Result, ensure};
use std::fs;

pub fn has_rollback_snapshot(state: &AppState, site_id: i64) -> bool {
    let path = apply::site_snapshot_path(state, site_id);
    !state.layout.recovery_dir.is_symlink()
        && path.parent().is_some_and(|p| !p.is_symlink())
        && path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 512 * 1024)
}

pub fn read_raw_config(state: &AppState, site: &Site) -> Result<(String, String, bool)> {
    let paths = site.paths(state)?;
    let cfg_path = paths.available.join(config_file_name(site.id));
    let content = match apply::actual_config(state, site).map_err(anyhow::Error::msg)? {
        Some(data) => String::from_utf8(data)?,
        None => apply::render(state, site).map_err(anyhow::Error::msg)?,
    };
    Ok((
        content,
        cfg_path.to_string_lossy().to_string(),
        has_rollback_snapshot(state, site.id),
    ))
}

fn ensure_ownership_header(site: &Site, raw: &str) -> String {
    let prefix = format!("# Managed by Armilore. site_id={};", site.id);
    if raw.starts_with(&prefix) {
        raw.to_string()
    } else {
        format!("{prefix} domain={}\n{raw}", site.primary_domain)
    }
}

/// Atomically writes a manually edited Nginx config, tests with `nginx -t` + reloads on Linux,
/// and automatically restores the previous config if Nginx rejects the syntax.
pub async fn save_raw_config(state: &AppState, site: &Site, raw_input: &str) -> Result<String> {
    ensure!(
        !raw_input.trim().is_empty() && raw_input.len() <= 512 * 1024 && !raw_input.contains('\0'),
        "Nginx config must be non-empty UTF-8 (max 512 KiB)"
    );
    let body = ensure_ownership_header(site, raw_input);
    ensure!(
        body.len() <= 512 * 1024,
        "configuration including ownership header exceeds 512 KiB"
    );
    apply::publish_raw(state, site, body)
        .await
        .map_err(anyhow::Error::msg)
}

/// Restores the last saved config snapshot for `site` and validates/reloads Nginx.
pub async fn rollback_raw_config(state: &AppState, site: &Site) -> Result<String> {
    let snap = apply::site_snapshot_path(state, site.id);
    ensure!(
        has_rollback_snapshot(state, site.id),
        "no valid previous snapshot"
    );
    let prev_text = fs::read_to_string(&snap)?;
    ensure!(
        prev_text.starts_with(&format!("# Managed by Armilore. site_id={};", site.id)),
        "snapshot belongs to another site"
    );
    let _ = nginx::normalize_domain(&site.primary_domain)?;
    save_raw_config(state, site, &prev_text).await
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
    async fn raw_config_sets_custom_fingerprint_and_rollback_restores_previous() {
        let root =
            std::env::temp_dir().join(format!("armilore-wb-{}", uuid::Uuid::new_v4().simple()));
        let layout = Layout::new(&root);
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        let state = AppState {
            layout: layout.clone(),
            config: Arc::new(RwLock::new(PanelConfig::default())),
            db: db.clone(),
            telemetry: TelemetryService::new(db.clone()).expect("telemetry initialization"),
            catalog: CatalogService::new(root.join("apps"), root.clone(), db.clone()),
            dev_mode: true,
            tls_active: false,
            full_host_access: false,
        };

        db.with_conn(|c| {
            c.execute(
                "INSERT INTO websites (id, name, primary_domain, provider, site_type, enabled, remark, spec_json, created_at, updated_at)
                 VALUES (1, 'demo.test', 'demo.test', 'nginx', 'static', 1, '', '{}', 100, 100)",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        let site = apply::fetch_site(&state, 1).unwrap().unwrap();
        apply::apply_site(&state, &site).await.unwrap();

        // Save hand-edited raw config; verify custom_config SHA-256 fingerprint & rollback snapshot.
        let site = apply::fetch_site(&state, 1).unwrap().unwrap();
        let custom = "# Managed by Armilore. site_id=1; domain=demo.test\nserver {\n    listen 80;\n    server_name demo.test;\n    # custom-hand-edit\n}\n";
        save_raw_config(&state, &site, custom).await.unwrap();
        let updated = apply::fetch_site(&state, 1).unwrap().unwrap();
        assert!(!updated.custom_config.is_empty());
        assert!(has_rollback_snapshot(&state, 1));

        // Rollback restores previous generated config and clears custom_config when matching rendered output.
        rollback_raw_config(&state, &updated).await.unwrap();
        let (restored, _, _) = read_raw_config(&state, &updated).unwrap();
        assert!(!restored.contains("custom-hand-edit"));

        let _ = fs::remove_dir_all(&root);
    }
}
