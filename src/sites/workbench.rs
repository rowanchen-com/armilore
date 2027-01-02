//! Website workbench persistence: raw Nginx config editing with `nginx -t`
//! validation and one-click rollback to the previous snapshot.

use crate::sites::apply::{self, Site};
use crate::sites::nginx;
use crate::state::AppState;
use anyhow::{Result, ensure};

pub fn has_rollback_snapshot(state: &AppState, site_id: i64) -> bool {
    let path = apply::site_snapshot_path(state, site_id);
    !state.layout.recovery_dir.is_symlink()
        && path.parent().is_some_and(|p| !p.is_symlink())
        && path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 512 * 1024)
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
pub async fn save_raw_config(
    state: &AppState,
    site: &Site,
    raw_input: &str,
    revision: &str,
) -> Result<String> {
    ensure!(
        !raw_input.trim().is_empty() && raw_input.len() <= 512 * 1024 && !raw_input.contains('\0'),
        "Nginx config must be non-empty UTF-8 (max 512 KiB)"
    );
    let body = ensure_ownership_header(site, raw_input);
    ensure!(
        body.len() <= 512 * 1024,
        "configuration including ownership header exceeds 512 KiB"
    );
    apply::publish_raw(state, site, body, revision)
        .await
        .map_err(anyhow::Error::msg)
}

pub fn read_snapshot(state: &AppState, site: &Site) -> Result<String> {
    let snap = apply::site_snapshot_path(state, site.id);
    ensure!(
        has_rollback_snapshot(state, site.id),
        "no valid previous snapshot"
    );
    let prev_text = String::from_utf8(crate::catalog::instances::snapshots::read_file(
        &snap,
        512 * 1024,
    )?)?;
    ensure!(
        prev_text.starts_with(&format!("# Managed by Armilore. site_id={};", site.id)),
        "snapshot belongs to another site"
    );
    let _ = nginx::normalize_site_domain(&site.primary_domain)?;
    Ok(prev_text)
}

/// Only apply the exact snapshot shown to the administrator.
pub async fn rollback_raw_config(
    state: &AppState,
    site: &Site,
    revision: &str,
    expected: &str,
) -> Result<String> {
    let prev_text = read_snapshot(state, site)?;
    ensure!(
        crate::auth::sha256_hex(&prev_text) == expected,
        "snapshot changed; review the previous version again"
    );
    save_raw_config(state, site, &prev_text, revision).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::CatalogService;
    use crate::config::{Layout, PanelConfig};
    use crate::db::Database;
    use crate::telemetry::TelemetryService;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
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
            catalog: CatalogService::new(&layout, db.clone()),
            listen_addr: ([127, 0, 0, 1], 18080).into(),
            panel_tls: None,
        };

        let package = state.catalog.catalog_dir().join("web");
        crate::catalog::fixture_release(&package, "1.0");
        fs::write(package.join("run.sh"), "#!/bin/sh\n").unwrap();
        fs::write(
            package.join("data.yml"),
            r#"schema_version: 1
id: web
name: Web
version: '1.0'
group: web
kind: container
deployment: container
capabilities: [container, web.nginx]
compatibility: { min_panel: "0.0.1", architectures: [amd64, arm64] }
lifecycle: {verify: running, rollback: none}
actions: [{id: install}, {id: test}, {id: reload}]
workbench:
  config_check: test-reload
  config_path: ${ARMILORE_ROOT}/docker/apps/${ARMILORE_INSTANCE_NAME}/conf/nginx.conf
  log_path: ${ARMILORE_ROOT}/docker/apps/${ARMILORE_INSTANCE_NAME}/logs/error.log
"#,
        )
        .unwrap();
        let (_, digest) = state.catalog.capture_bundle("web").unwrap();
        let home = layout.docker_dir.join("apps/web");
        fs::create_dir_all(home.join("conf/sites-enabled")).unwrap();
        fs::create_dir_all(home.join("conf/sites-available")).unwrap();
        fs::write(home.join("conf/nginx.conf"), "events {}\n").unwrap();
        // Exercise the real command, include and rollback paths without a system daemon.
        let bin = home.join("mock-docker");
        fs::write(
            &bin,
            r#"#!/bin/sh
set -eu
test "$1" = exec && test "$3" = nginx && test "$4" = -c && test -f "$5" || exit 1
site="$(dirname "$5")/sites-enabled/armilore-1.conf"
test -f "$site"
case "$6" in
  -t) ! grep -q 'reject-this' "$site" ;;
  -T) printf '# configuration file %s:\n' "$site" ;;
  -s) test "$7" = reload && echo reload >> "$(dirname "$5")/../reloads" ;;
  *) exit 1 ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).unwrap();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO app_installs(id, package, name, deployment, version, bundle_digest)
                 VALUES (1, 'web', 'web', 'container', '1.0', ?1)",
                [digest],
            )?;
            c.execute(
                "INSERT INTO websites (id, name, primary_domain, provider, site_type, enabled, remark, spec_json, created_at, updated_at)
                 VALUES (1, 'demo.test', 'demo.test', 'web', 'static', 1, '', json_object('provider_install_id',1), 100, 100)",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        apply::TEST_DOCKER.scope(bin, async {
        let site = apply::fetch_site(&state, 1).unwrap().unwrap();
        apply::apply_site(&state, &site).await.unwrap();

        // Save hand-edited raw config; verify custom_config SHA-256 fingerprint & rollback snapshot.
        let site = apply::fetch_site(&state, 1).unwrap().unwrap();
        let custom = "# Managed by Armilore. site_id=1; domain=demo.test\nserver {\n    listen 80;\n    server_name demo.test;\n    # custom-hand-edit\n}\n";
        let revision = apply::inspect_config(&state, &site).unwrap().revision;
        assert!(
            save_raw_config(&state, &site, "reject-this", &revision)
                .await
                .is_err()
        );
        assert_eq!(
            apply::inspect_config(&state, &site).unwrap().revision,
            revision
        );
        save_raw_config(&state, &site, custom, &revision)
            .await
            .unwrap();
        let updated = apply::fetch_site(&state, 1).unwrap().unwrap();
        assert!(!updated.custom_config.is_empty());
        assert!(has_rollback_snapshot(&state, 1));

        // Rollback restores previous generated config and clears custom_config when matching rendered output.
        let expected = crate::auth::sha256_hex(read_snapshot(&state, &updated).unwrap());
        let revision = apply::inspect_config(&state, &updated).unwrap().revision;
        rollback_raw_config(&state, &updated, &revision, &expected)
            .await
            .unwrap();
        let updated = apply::fetch_site(&state, 1).unwrap().unwrap();
        assert!(updated.custom_config.is_empty());
        let restored = apply::inspect_config(&state, &updated).unwrap().content;
        assert!(!restored.contains("custom-hand-edit"));
        assert_eq!(
            fs::read_to_string(home.join("reloads"))
                .unwrap()
                .lines()
                .count(),
            3
        );
        }).await;
        let _ = fs::remove_dir_all(&root);
    }
}
