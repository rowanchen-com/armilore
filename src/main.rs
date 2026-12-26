//! Armilore, a self-hosted Linux server control panel. One binary serves the JSON API and
//! the embedded React SPA, and carries the recovery commands.

mod acme;
mod adopt;
mod agent;
mod auth;
mod backup_engine;
mod catalog;
mod cli;
mod config;
mod confval;
mod db;
mod distro;
mod docker;
mod files;
mod files_advanced;
mod http;
mod jobs;
mod logging;
mod native_apps;
mod net_http;
mod ops;
mod pty;
mod recovery;
mod server;
mod sites;
mod state;
mod storage;
mod task_recovery;
mod telemetry;
mod tls;

use clap::Parser;
use cli::{Cli, Command, ServeArgs};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = tls::crypto_provider().install_default();
    tracing_subscriber::fmt()
        .with_ansi(false)
        .with_writer(logging::PanelLogMakeWriter)
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    match Cli::parse()
        .command
        .unwrap_or_else(|| Command::Serve(ServeArgs::default()))
    {
        Command::Serve(args) => server::serve(args).await,
        Command::Agent {
            root,
            listen,
            ca,
            cert,
            key,
            token,
            token_file,
            allow_terminal,
        } => {
            let token = if let Some(path) = token_file {
                let meta = path.symlink_metadata()?;
                anyhow::ensure!(
                    meta.is_file() && meta.len() <= 4096,
                    "invalid agent token file"
                );
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    anyhow::ensure!(
                        meta.permissions().mode() & 0o077 == 0,
                        "agent token file must be owner-only (0600)"
                    );
                }
                std::fs::read_to_string(path)?
            } else {
                token.unwrap_or_default()
            };
            agent::server::run_agent_cli(
                &listen,
                &ca,
                &cert,
                &key,
                token.trim(),
                &root,
                allow_terminal,
            )
            .await
        }
        Command::Version => {
            cli::version();
            Ok(())
        }
        Command::Status { root } => cli::status(root),
        Command::Restore {
            root,
            backup,
            sha256,
            confirm,
            keep_agents,
        } => {
            if keep_agents {
                recovery::restore_with_bindings(root, backup, sha256, confirm, true)
            } else {
                recovery::restore(root, backup, sha256, confirm)
            }
        }
        Command::ResetEntrance { root } => cli::reset_entrance(root),
        Command::ResetPassword {
            username,
            root,
            password,
        } => cli::reset_password(root, username, password),
    }
}
