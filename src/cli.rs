//! Command-line interface: the clap definitions, data-root resolution and every command
//! except `serve`.

use crate::auth::hash_password;
use crate::config::{
    BUILD_CHANNEL, BUILD_ID, BUILD_SHA, BUILD_TIME, Layout, PanelConfig, VERSION, random_alnum,
};
use crate::db::Database;
use anyhow::Result;
use clap::{Args, Parser, Subcommand};
use std::path::PathBuf;

#[derive(Parser)]
#[command(name = "armilore", version = VERSION, about = "Armilore — Rust + React server control panel")]
pub struct Cli {
    #[command(subcommand)]
    pub command: Option<Command>,
}

#[derive(Subcommand)]
pub enum Command {
    /// Start the Armilore panel server
    Serve(ServeArgs),
    /// Start the mTLS remote node agent daemon
    Agent {
        /// Root containing this agent's managed sites, Compose projects and state.
        #[arg(long, default_value = "/opt/armilore")]
        root: PathBuf,
        /// Listen address (e.g. 0.0.0.0:18443)
        #[arg(long, default_value = "0.0.0.0:18443")]
        listen: String,
        /// Path to node CA certificate PEM
        #[arg(long)]
        ca: PathBuf,
        /// Path to agent server certificate PEM
        #[arg(long)]
        cert: PathBuf,
        /// Path to agent server private key PEM
        #[arg(long)]
        key: PathBuf,
        /// Owner-only file containing the enrollment token.
        #[arg(long)]
        token_file: PathBuf,
        /// Allow host and container terminals, container files and panel task output for enrolled administrators.
        #[arg(long)]
        allow_terminal: bool,
    },
    /// Show version information
    Version,
    /// Show the source URL, copyright notice and license
    License,
    /// Private entry point for a queued, locally recorded upgrade.
    #[command(hide = true)]
    InternalUpdate {
        id: String,
        #[arg(long)]
        snapshot: bool,
    },
    #[command(hide = true)]
    InternalRestore {
        #[arg(long)]
        root: PathBuf,
        #[arg(long)]
        backup: String,
        #[arg(long)]
        sha256: String,
        #[arg(long)]
        keep_agents: bool,
        #[arg(long)]
        confirm: bool,
    },
    /// Read the local listener or take an offline snapshot for the installer.
    #[command(hide = true)]
    InternalUpgrade {
        #[arg(long)]
        root: PathBuf,
        #[arg(long)]
        snapshot: Option<String>,
    },
    /// Check an app store's apps directory without changing the installed catalog.
    CheckCatalog { path: PathBuf },
    /// Add an HTTPS Docker Hub mirror and restart Docker if the configuration changes.
    AddDockerMirror { url: String },
    /// Create the first administrator from two piped lines (username, password).
    /// An empty password generates one in panel/conf/initial-login.txt.
    InitAdmin {
        #[arg(long)]
        root: PathBuf,
    },
    /// Print current panel status and entrance
    Status {
        #[arg(long)]
        root: Option<PathBuf>,
    },
    /// Restore the panel SQLite database offline from a verified snapshot.
    Restore {
        #[arg(long)]
        root: Option<PathBuf>,
        #[arg(long)]
        backup: String,
        #[arg(long)]
        sha256: String,
        /// Give restored administrators access to still-enrolled nodes whose identity matches the snapshot.
        #[arg(long)]
        keep_agents: bool,
        /// Confirm rollback of panel users/settings and revocation of all API and MCP keys.
        #[arg(long)]
        confirm: bool,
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

// No doc comment here: clap would turn it into help text for `serve`.
#[derive(Args, Default)]
pub struct ServeArgs {
    /// Data root directory (default: /opt/armilore on Linux)
    #[arg(long)]
    pub root: Option<PathBuf>,
    /// Listen address override (e.g. 127.0.0.1:18080)
    #[arg(long)]
    pub listen: Option<String>,
    /// Security entrance path override
    #[arg(long)]
    pub entrance: Option<String>,
    /// Default UI locale when browser preferences are unavailable (e.g. de, fr, ja, ko)
    #[arg(long)]
    pub locale: Option<String>,
}

/// Prefer an explicit root, then the installed binary's layout, then platform defaults.
pub fn resolve_root(explicit: Option<PathBuf>) -> PathBuf {
    if let Some(p) = explicit {
        return p;
    }
    if let Ok(exe) = std::env::current_exe()
        && exe.ends_with("panel/bin/armilore")
        && let Some(root) = exe.ancestors().nth(3)
        && Layout::new(root).config_path().is_file()
    {
        return root.to_owned();
    }
    PathBuf::from("/opt/armilore")
}

pub fn version() {
    println!("Armilore v{VERSION} (Rust/{})", std::env::consts::ARCH);
    if let (Some(id), Some(sha), Some(time)) = (BUILD_ID, BUILD_SHA, BUILD_TIME) {
        println!("{BUILD_CHANNEL} #{id} {sha:.12} {time}");
    }
}

pub fn init_admin(root: PathBuf) -> Result<()> {
    use std::io::{BufRead, IsTerminal, Read};

    let input = std::io::stdin();
    anyhow::ensure!(
        !input.is_terminal(),
        "pipe the username and password on separate lines"
    );
    let mut lines = std::io::BufReader::new(input.lock().take(512)).lines();
    let username = lines
        .next()
        .transpose()?
        .ok_or_else(|| anyhow::anyhow!("missing username"))?;
    let password = lines
        .next()
        .transpose()?
        .ok_or_else(|| anyhow::anyhow!("missing password line"))?;
    anyhow::ensure!(lines.next().is_none(), "expected two input lines");
    let layout = Layout::new(std::path::absolute(root)?);
    layout.ensure_dirs()?;
    let _service = layout.lock_service()?;
    let db = Database::open(&layout.db_path())?;
    crate::auth::bootstrap::initialize(&layout, &db, &username, &password)
}

pub fn status(root: Option<PathBuf>) -> Result<()> {
    let layout = Layout::new(resolve_root(root));
    let cfg = PanelConfig::load(&layout.config_path())?;
    let origin = cfg.login_origin(cfg.listen.parse()?);
    version();
    println!("Root     : {}", layout.root.display());
    println!("Listen   : {}", cfg.listen);
    println!("Entrance : {origin}/{}/", cfg.entrance);
    println!(
        "TLS      : {}",
        if cfg.tls_enabled {
            "enabled"
        } else {
            "disabled"
        }
    );
    Ok(())
}

pub fn reset_entrance(root: Option<PathBuf>) -> Result<()> {
    let layout = Layout::new(resolve_root(root));
    let mut cfg = PanelConfig::load(&layout.config_path())?;
    cfg.entrance = random_alnum(12);
    cfg.save(&layout.config_path())?;
    println!("New entrance: /{}", cfg.entrance);
    Ok(())
}

/// Sets a new password for the only enabled administrator (or `--username`), revoking its
/// sessions and MCP keys. Without `--password` a random one is generated and printed.
pub fn reset_password(
    root: Option<PathBuf>,
    username: Option<String>,
    password: Option<String>,
) -> Result<()> {
    let layout = Layout::new(resolve_root(root));
    anyhow::ensure!(
        layout.db_path().is_file(),
        "no panel database in {}",
        layout.root.display()
    );
    let db = Database::open(&layout.db_path())?;
    let generated = password.is_none();
    let new_pass = password.unwrap_or_else(|| random_alnum(24));
    crate::auth::validate_new_password(&new_pass)?;
    let hash = hash_password(&new_pass)?;
    let now = jiff::Timestamp::now().as_second();
    let account = db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let matches: Vec<(i64, String)> = tx
            .prepare(
                "SELECT id, username FROM users
             WHERE role='admin' AND enabled=1 AND (?1 IS NULL OR username=?1) LIMIT 2",
            )?
            .query_map(rusqlite::params![username], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let [(id, account)] = matches.as_slice() else {
            anyhow::bail!("Select exactly one enabled administrator using --username");
        };
        tx.execute(
            "UPDATE users SET password_hash=?1, updated_at=?2 WHERE id=?3",
            rusqlite::params![hash, now, id],
        )?;
        crate::auth::revoke_credentials(&tx, *id)?;
        tx.commit()?;
        Ok(account.clone())
    })?;
    crate::auth::bootstrap::forget(&layout, &account);
    println!("Administrator password reset for {account}. Previous sessions revoked.");
    if generated {
        println!("New password: {new_pass}");
    }
    Ok(())
}
