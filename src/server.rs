//! `armilore serve`: prepares the data root, configuration and database, creates the first
//! administrator, starts telemetry and the scheduler, then serves HTTP or HTTPS.

use crate::auth::ensure_admin_user;
use crate::catalog::CatalogService;
use crate::cli::{ServeArgs, resolve_root};
use crate::config::{
    Layout, PanelConfig, VERSION, discover_catalog_dir, random_alnum, sanitize_entrance,
};
use crate::db::Database;
use crate::state::AppState;
use crate::telemetry::TelemetryService;
use crate::tls::ensure_panel_cert;
use crate::{http, jobs};
use anyhow::Result;
use std::io::Write;
use std::net::SocketAddr;
use std::sync::{Arc, RwLock};

pub async fn serve(args: ServeArgs) -> Result<()> {
    let ServeArgs {
        root,
        listen,
        entrance,
        locale,
        catalog,
        dev,
    } = args;
    let root = resolve_root(root, dev);
    let layout = Layout::new(std::path::absolute(root)?);
    layout.ensure_dirs()?;

    let mut cfg = PanelConfig::load_or_create(&layout.config_path())?;
    if dev && listen.is_none() {
        cfg.listen = "127.0.0.1:18080".into();
    }
    if dev && entrance.is_none() {
        cfg.entrance = "armilore".into();
    }
    if let Some(l) = listen {
        cfg.listen = l;
    }
    if let Some(e) = entrance {
        cfg.entrance = sanitize_entrance(&e);
    }
    if let Some(loc) = locale {
        cfg.locale = loc;
    }
    let listen_addr: SocketAddr = cfg.listen.parse()?;
    if dev {
        anyhow::ensure!(
            listen_addr.ip().is_loopback(),
            "Development mode requires a loopback address"
        );
        cfg.tls_enabled = false;
    } else {
        cfg.save(&layout.config_path())?;
    }

    let db = Database::open(&layout.db_path())?;
    let uninitialized: bool = db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM users WHERE role='admin')",
            [],
            |r| r.get(0),
        )?)
    })?;
    let (init_user, init_pass) = if dev {
        ("admin".to_string(), "armilore-dev-pass".to_string())
    } else {
        (random_alnum(12), random_alnum(24))
    };
    if uninitialized {
        if !dev {
            write_bootstrap(&layout, &init_user, &init_pass)?;
        }
        ensure_admin_user(&db, &init_user, &init_pass)?;
    }

    let telemetry = TelemetryService::new(db.clone());
    let catalog_dir = discover_catalog_dir(&layout, catalog.as_deref());
    let catalog = CatalogService::new(catalog_dir.clone(), db.clone());

    let tls_enabled = cfg.tls_enabled && !dev;
    let entrance_str = cfg.entrance.clone();

    let state = AppState {
        layout: layout.clone(),
        config: Arc::new(RwLock::new(cfg)),
        db,
        telemetry: telemetry.clone(),
        catalog,
        dev_mode: dev,
        tls_active: tls_enabled,
        full_host_access: cfg!(target_os = "linux") && !dev,
    };

    jobs::start(state.clone())?;
    let app = http::router(state);
    let scheme = if tls_enabled { "https" } else { "http" };
    // The target stays `armilore`, as it was when these lines were logged from main.rs.
    tracing::info!(target: "armilore", "Armilore v{VERSION} starting on {scheme}://{listen_addr}/{entrance_str}/");
    tracing::info!(target: "armilore", "Catalog directory: {}", catalog_dir.display());
    if uninitialized && !dev {
        tracing::info!(target: "armilore", "Initial administrator credentials saved to panel/conf/initial-login.txt. Change the password after signing in.");
    }

    if tls_enabled {
        let snap = telemetry.snapshot();
        ensure_panel_cert(
            &layout.panel_cert_path(),
            &layout.panel_key_path(),
            &snap.host.ips,
        )?;
        let rustls_cfg = axum_server::tls_rustls::RustlsConfig::from_pem_file(
            layout.panel_cert_path(),
            layout.panel_key_path(),
        )
        .await?;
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

/// Writes the generated first-admin credentials to a new owner-only file.
fn write_bootstrap(layout: &Layout, username: &str, password: &str) -> Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(layout.initial_login_path())?;
    writeln!(file, "{username}\n{password}")?;
    file.sync_all()?;
    Ok(())
}
