mod app_actions;
mod auth;
mod jobs;
mod config;
mod db;
mod embed;
mod handlers;
mod router;
mod site_config;
mod state;
mod store;
mod telemetry;
mod tls;

use crate::auth::{ensure_admin_user, hash_password};
use crate::config::{Layout, PanelConfig, VERSION, discover_catalog_dir, random_alnum, sanitize_entrance};
use crate::db::Database;
use crate::router::build_router;
use crate::state::AppState;
use crate::store::CatalogService;
use crate::telemetry::TelemetryService;
use crate::tls::ensure_panel_cert;
use anyhow::Result;
use clap::{Parser, Subcommand};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use tracing_subscriber::EnvFilter;

#[derive(Parser)]
#[command(name = "armilore", version = VERSION, about = "Armilore — Rust + React server control panel")]
struct Cli {
    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Subcommand)]
enum Commands {
    /// Start the Armilore panel server
    Serve {
        /// Data root directory (default: /opt/armilore on Linux, .armilore-dev in --dev mode)
        #[arg(long)]
        root: Option<PathBuf>,
        /// Listen address override (e.g. 127.0.0.1:18080)
        #[arg(long)]
        listen: Option<String>,
        /// Security entrance path override
        #[arg(long)]
        entrance: Option<String>,
        /// Default locale (zh-CN | zh-TW | en)
        #[arg(long)]
        locale: Option<String>,
        /// Explicit app catalog directory
        #[arg(long)]
        catalog: Option<PathBuf>,
        /// Enable local development mode (HTTP, predictable dev credentials)
        #[arg(long)]
        dev: bool,
    },
    /// Show version information
    Version,
    /// Print current panel status and entrance
    Status {
        #[arg(long)]
        root: Option<PathBuf>,
    },
    /// Reset security entrance to a new random string
    ResetEntrance {
        #[arg(long)]
        root: Option<PathBuf>,
    },
    /// Reset administrator password
    ResetPassword {
        /// Select the administrator explicitly if there is more than one.
        #[arg(long)]
        username: Option<String>,
        #[arg(long)]
        root: Option<PathBuf>,
        #[arg(long)]
        password: Option<String>,
    },
}

fn resolve_root(explicit: Option<PathBuf>, dev: bool) -> PathBuf {
    if let Some(p) = explicit {
        return p;
    }
    if dev || cfg!(windows) {
        return std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(".armilore-dev");
    }
    PathBuf::from("/opt/armilore")
}

#[tokio::main]
async fn main() -> Result<()> {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .init();

    let cli = Cli::parse();
    match cli.command.unwrap_or(Commands::Serve {
        root: None,
        listen: None,
        entrance: None,
        locale: None,
        catalog: None,
        dev: false,
    }) {
        Commands::Version => {
            println!("Armilore v{VERSION} (Rust/{})", std::env::consts::ARCH);
            Ok(())
        }
        Commands::Status { root } => {
            let layout = Layout::new(resolve_root(root, false));
            let cfg = PanelConfig::load_or_create(&layout.config_path())?;
            let scheme = if cfg.tls_enabled { "https" } else { "http" };
            println!("Armilore v{VERSION}");
            println!("Root     : {}", layout.root.display());
            println!("Listen   : {}", cfg.listen);
            println!("Entrance : {scheme}://<host>/{}/", cfg.entrance);
            println!("TLS      : {}", if cfg.tls_enabled { "enabled" } else { "disabled" });
            Ok(())
        }
        Commands::ResetEntrance { root } => {
            let layout = Layout::new(resolve_root(root, false));
            let mut cfg = PanelConfig::load_or_create(&layout.config_path())?;
            cfg.entrance = random_alnum(12);
            cfg.save(&layout.config_path())?;
            println!("New entrance: /{}", cfg.entrance);
            Ok(())
        }
        Commands::ResetPassword { root, password, username } => {
            let layout = Layout::new(resolve_root(root, false));
            let db = Database::open(&layout.db_path())?;
            let generated=password.is_none();
            let new_pass = password.unwrap_or_else(|| random_alnum(24));
            anyhow::ensure!((12..=256).contains(&new_pass.len()),"Password must be 12–256 bytes");
            let hash = hash_password(&new_pass)?;
            let now = chrono::Utc::now().timestamp();
            let account=db.with_conn(|c|{
                let tx=c.unchecked_transaction()?;
                let (count,id,account):(i64,Option<i64>,Option<String>)=tx.query_row(
                    "SELECT count(*),min(id),min(username) FROM users WHERE role='admin' AND enabled=1 AND (?1 IS NULL OR username=?1)",
                    rusqlite::params![username],|row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)))?;
                anyhow::ensure!(count==1,"Select exactly one enabled administrator using --username");
                tx.execute("UPDATE users SET password_hash=?1, updated_at=?2 WHERE id=?3",rusqlite::params![hash,now,id])?;
                tx.execute("DELETE FROM sessions WHERE user_id=?1",[id])?;
                tx.execute("DELETE FROM mcp_keys WHERE member_id=?1",[id])?;
                tx.commit()?;
                Ok(account.unwrap_or_default())
            })?;
            let _ = std::fs::remove_file(layout.conf_dir.join("initial-login.txt"));
            println!("Administrator password reset for {account}. Previous sessions revoked.");
            if generated {println!("New password: {new_pass}");}
            Ok(())
        }
        Commands::Serve {
            root,
            listen,
            entrance,
            locale,
            catalog,
            dev,
        } => run_server(root, listen, entrance, locale, catalog, dev).await,
    }
}

fn write_bootstrap(layout:&Layout, username:&str,password:&str)->Result<()>{
    use std::io::Write;
    let mut options=std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)] {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file=options.open(layout.conf_dir.join("initial-login.txt"))?;
    writeln!(file,"{username}\n{password}")?;
    file.sync_all()?;
    Ok(())
}

async fn run_server(
    root: Option<PathBuf>,
    listen_override: Option<String>,
    entrance_override: Option<String>,
    locale_override: Option<String>,
    catalog_override: Option<PathBuf>,
    dev: bool,
) -> Result<()> {
    let root=resolve_root(root,dev);
    let layout = Layout::new(std::path::absolute(root)?);
    layout.ensure_dirs()?;

    let mut cfg = PanelConfig::load_or_create(&layout.config_path())?;
    if dev && listen_override.is_none(){cfg.listen="127.0.0.1:18080".into();}
    if dev&&entrance_override.is_none(){cfg.entrance="armilore".into();}
    if let Some(l) = listen_override {
        cfg.listen = l;
    }
    if let Some(e) = entrance_override {
        cfg.entrance = sanitize_entrance(&e);
    }
    if let Some(loc) = locale_override {
        cfg.locale = loc;
    }
    let listen_addr: SocketAddr = cfg.listen.parse()?;
    if dev {
        anyhow::ensure!(listen_addr.ip().is_loopback(),"Development mode requires a loopback address");
        cfg.tls_enabled = false;
    } else {
        cfg.save(&layout.config_path())?;
    }

    let db = Database::open(&layout.db_path())?;
    let uninitialized:bool=db.with_conn(|c|Ok(c.query_row("SELECT NOT EXISTS(SELECT 1 FROM users WHERE role='admin')",[],|r|r.get(0))?))?;
    let (init_user, init_pass) = if dev {
        ("admin".to_string(), "armilore-dev-pass".to_string())
    } else {
        (random_alnum(12), random_alnum(24))
    };
    if uninitialized{
        if !dev {write_bootstrap(&layout,&init_user,&init_pass)?;}
        ensure_admin_user(&db, &init_user, &init_pass)?;
    }

    let telemetry = TelemetryService::new(db.clone());
    let catalog_dir = discover_catalog_dir(&layout, catalog_override.as_deref());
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
        full_host_access: cfg!(target_os="linux") && !dev,
    };

    jobs::start(state.clone())?;
    let app = build_router(state);
    let scheme = if tls_enabled { "https" } else { "http" };
    tracing::info!("Armilore v{VERSION} starting on {scheme}://{listen_addr}/{entrance_str}/");
    tracing::info!("Catalog directory: {}", catalog_dir.display());
    if uninitialized && !dev {tracing::info!("Initial administrator credentials saved to panel/conf/initial-login.txt. Change the password after signing in.");}

    if tls_enabled {
        let snap = telemetry.snapshot();
        ensure_panel_cert(&layout.panel_cert_path(), &layout.panel_key_path(), &snap.host.ips)?;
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
        axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await?;
    }

    Ok(())
}
