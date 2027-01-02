//! `armilore serve`: prepares the data root, configuration and database, creates the first
//! administrator, starts telemetry and the scheduler, then serves HTTP or HTTPS.

use crate::auth::bootstrap;
use crate::catalog::CatalogService;
use crate::cli::{ServeArgs, resolve_root};
use crate::config::{Layout, PanelConfig, VERSION, random_alnum};
use crate::db::Database;
use crate::state::AppState;
use crate::telemetry::TelemetryService;
use crate::{http, schedules};
use anyhow::Result;
use std::net::SocketAddr;
use std::sync::{Arc, RwLock};

pub async fn serve(args: ServeArgs) -> Result<()> {
    let ServeArgs {
        root,
        listen,
        entrance,
        locale,
    } = args;
    let root = resolve_root(root);
    let layout = Layout::new(std::path::absolute(root)?);
    layout.ensure_dirs()?;
    crate::logging::attach_logs_dir(layout.logs_dir().to_path_buf());
    let _service_guard = layout.lock_service()?;

    let mut cfg = PanelConfig::load_or_create(&layout.config_path())?;
    if let Some(l) = listen {
        cfg.listen = l;
    }
    if let Some(e) = entrance {
        cfg.entrance = e.trim().trim_matches('/').to_owned();
    }
    cfg.check_entrance()?;
    if let Some(loc) = locale {
        cfg.locale = loc;
    }
    let listen_addr: SocketAddr = cfg.listen.parse()?;
    cfg.save(&layout.config_path())?;

    let db = Database::open(&layout.db_path())?;
    if crate::docker::registry::import_existing(&db, &layout).is_err() {
        // A broken Docker config must not lock administrators out of the panel.
        tracing::warn!(
            "Docker registry import deferred. Check Docker configuration and panel storage permissions."
        );
    }
    let uninitialized: bool = db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM users WHERE role='admin')",
            [],
            |r| r.get(0),
        )?)
    })?;
    if uninitialized {
        bootstrap::initialize(&layout, &db, &random_alnum(12), "")?;
    }

    let telemetry = TelemetryService::new(db.clone())?;
    let catalog = CatalogService::new(&layout, db.clone());

    let panel_tls = if cfg.tls_enabled {
        Some(
            crate::tls::panel::listener(&layout, &cfg, &db, telemetry.snapshot().host.ips.clone())
                .await?,
        )
    } else {
        None
    };

    let state = AppState {
        layout: layout.clone(),
        listen_addr,
        config: Arc::new(RwLock::new(cfg)),
        db,
        telemetry: telemetry.clone(),
        catalog,
        panel_tls: panel_tls.clone(),
    };

    let reconciled = match crate::tasks::reconcile_interrupted_tasks(&state.db) {
        Ok(count) => {
            if count > 0 {
                tracing::warn!("reconciled {count} interrupted task(s) from prior run");
            }
            true
        }
        Err(err) => {
            tracing::error!("could not reconcile interrupted tasks: {err:#}");
            false
        }
    };
    crate::firewall::safety::resume_firewall_switch(&state);
    if reconciled && let Err(err) = crate::host::projects::git::resume_interrupted(&state).await {
        tracing::error!("interrupted Git release: {err:#}");
    }
    if let Err(err) = crate::docker::compose_backup::resume_interrupted(&state).await {
        tracing::error!("interrupted Compose backup: {err:#}");
    }
    if let Err(err) = crate::catalog::project_backup::resume_interrupted(&state).await {
        tracing::error!("interrupted container backup: {err:#}");
    }
    {
        crate::acme::orders::recover(&state)?;
        let acme_state = state.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(3600));
            loop {
                ticker.tick().await;
                if let Err(err) = crate::acme::orders::renew_due(&acme_state) {
                    tracing::error!("ACME renewal scan failed: {err}");
                }
            }
        });
    }
    // Reclaim download staging locks before the first sweep removes orphaned files.
    let downloads_claimed = reconciled
        && crate::files::remote::resume_interrupted(&state)
            .await
            .inspect_err(|err| tracing::error!("download recovery unavailable: {err:#}"))
            .is_ok();
    crate::files::resumable::start_cleanup(state.clone(), downloads_claimed);
    schedules::start(state.clone())?;
    crate::telemetry::alerts::health::start(&state);
    crate::notifications::start(state.clone())?;
    tokio::spawn(crate::docker::prepare_bridge());
    let scheme = if panel_tls.is_some() { "https" } else { "http" };
    tracing::info!(target: "armilore", "Armilore v{VERSION} starting on {scheme}://{listen_addr}");
    tracing::info!(target: "armilore", "Catalog directory: {}", state.catalog.catalog_dir().display());
    if uninitialized {
        tracing::info!(target: "armilore", "Initial administrator credentials saved to panel/conf/initial-login.txt. Change the password after signing in.");
    }

    let app = http::router(state);
    if let Some(rustls_cfg) = panel_tls {
        axum_server::bind_rustls(listen_addr, rustls_cfg)
            .serve(app.into_make_service_with_connect_info::<SocketAddr>())
            .await?;
    } else {
        let listener = tokio::net::TcpListener::bind(listen_addr).await?;
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await?;
    }

    Ok(())
}
