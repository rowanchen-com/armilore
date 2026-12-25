//! Command-line interface: the clap definitions, data-root resolution and every command
//! except `serve`.

use crate::auth::hash_password;
use crate::config::{Layout, PanelConfig, VERSION, random_alnum};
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

// No doc comment here: clap would turn it into help text for `serve`.
#[derive(Args, Default)]
pub struct ServeArgs {
    /// Data root directory (default: /opt/armilore on Linux, .armilore-dev in --dev mode)
    #[arg(long)]
    pub root: Option<PathBuf>,
    /// Listen address override (e.g. 127.0.0.1:18080)
    #[arg(long)]
    pub listen: Option<String>,
    /// Security entrance path override
    #[arg(long)]
    pub entrance: Option<String>,
    /// Default locale (zh-CN | zh-TW | en)
    #[arg(long)]
    pub locale: Option<String>,
    /// Explicit app catalog directory
    #[arg(long)]
    pub catalog: Option<PathBuf>,
    /// Enable local development mode (HTTP, predictable dev credentials)
    #[arg(long)]
    pub dev: bool,
}

/// `--root`, else `.armilore-dev` under the working directory in dev mode and on Windows,
/// else `/opt/armilore`.
pub fn resolve_root(explicit: Option<PathBuf>, dev: bool) -> PathBuf {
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

pub fn version() {
    println!("Armilore v{VERSION} (Rust/{})", std::env::consts::ARCH);
}

pub fn status(root: Option<PathBuf>) -> Result<()> {
    let layout = Layout::new(resolve_root(root, false));
    let cfg = PanelConfig::load_or_create(&layout.config_path())?;
    let scheme = if cfg.tls_enabled { "https" } else { "http" };
    println!("Armilore v{VERSION}");
    println!("Root     : {}", layout.root.display());
    println!("Listen   : {}", cfg.listen);
    println!("Entrance : {scheme}://<host>/{}/", cfg.entrance);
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
    let layout = Layout::new(resolve_root(root, false));
    let mut cfg = PanelConfig::load_or_create(&layout.config_path())?;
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
    let layout = Layout::new(resolve_root(root, false));
    let db = Database::open(&layout.db_path())?;
    let generated = password.is_none();
    let new_pass = password.unwrap_or_else(|| random_alnum(24));
    anyhow::ensure!(
        (12..=256).contains(&new_pass.len()),
        "Password must be 12–256 bytes"
    );
    let hash = hash_password(&new_pass)?;
    let now = chrono::Utc::now().timestamp();
    let account = db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let (count, id, account): (i64, Option<i64>, Option<String>) = tx.query_row(
            "SELECT count(*),min(id),min(username) FROM users WHERE role='admin' AND enabled=1 AND (?1 IS NULL OR username=?1)",
            rusqlite::params![username],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        anyhow::ensure!(
            count == 1,
            "Select exactly one enabled administrator using --username"
        );
        tx.execute(
            "UPDATE users SET password_hash=?1, updated_at=?2 WHERE id=?3",
            rusqlite::params![hash, now, id],
        )?;
        tx.execute("DELETE FROM sessions WHERE user_id=?1", [id])?;
        tx.execute("DELETE FROM mcp_keys WHERE member_id=?1", [id])?;
        tx.commit()?;
        Ok(account.unwrap_or_default())
    })?;
    let _ = std::fs::remove_file(layout.initial_login_path());
    println!("Administrator password reset for {account}. Previous sessions revoked.");
    if generated {
        println!("New password: {new_pass}");
    }
    Ok(())
}
