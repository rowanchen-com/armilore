//! Armilore, a self-hosted Linux server control panel. One binary serves the JSON API and
//! the embedded React SPA, and carries the recovery commands.

mod auth;
mod catalog;
mod cli;
mod config;
mod db;
mod files;
mod http;
mod jobs;
mod server;
mod sites;
mod state;
mod telemetry;
mod tls;

use clap::Parser;
use cli::{Cli, Command, ServeArgs};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = tls::crypto_provider().install_default();
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    match Cli::parse()
        .command
        .unwrap_or_else(|| Command::Serve(ServeArgs::default()))
    {
        Command::Serve(args) => server::serve(args).await,
        Command::Version => {
            cli::version();
            Ok(())
        }
        Command::Status { root } => cli::status(root),
        Command::ResetEntrance { root } => cli::reset_entrance(root),
        Command::ResetPassword {
            username,
            root,
            password,
        } => cli::reset_password(root, username, password),
    }
}
