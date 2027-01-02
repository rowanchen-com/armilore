// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Rowan Chen. See NOTICE for the panel's section 7(b) attribution.
//! Armilore, a self-hosted Linux server control panel. One binary serves the JSON API and
//! the embedded React SPA, and carries the recovery commands.

#[cfg(not(target_os = "linux"))]
compile_error!("Armilore requires a Linux target.");

mod acme;
mod agent;
mod auth;
mod backups;
mod catalog;
mod cli;
mod config;
mod credentials;
mod databases;
mod db;
mod docker;
mod files;
mod firewall;
mod host;
mod http;
mod http_client;
mod logging;
mod notifications;
mod ops;
mod pty;
mod schedules;
mod server;
mod sites;
mod state;
mod storage;
mod tasks;
mod telemetry;
mod tls;
mod update;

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
        Command::InternalUpdate { id, snapshot } => update::worker(&id, snapshot),
        Command::InternalRestore {
            root,
            backup,
            sha256,
            keep_agents,
            confirm,
        } => backups::offline::worker(root, backup, sha256, keep_agents, confirm),
        Command::InternalUpgrade { root, snapshot } => update::installer(root, snapshot.as_deref()),
        Command::AddDockerMirror { url } => docker::daemon::configure_registry_mirror(&url).await,
        Command::CheckCatalog { path } => {
            let count = catalog::sync::validate_checkout(&path)?;
            println!("{count} apps");
            Ok(())
        }
        Command::InitAdmin { root } => cli::init_admin(root),
        Command::Agent {
            root,
            listen,
            ca,
            cert,
            key,
            token_file,
            allow_terminal,
        } => {
            let meta = token_file.symlink_metadata()?;
            anyhow::ensure!(
                meta.is_file() && meta.len() <= 4096,
                "invalid agent token file"
            );
            {
                use std::os::unix::fs::PermissionsExt;
                anyhow::ensure!(
                    meta.permissions().mode() & 0o077 == 0,
                    "agent token file must be owner-only (0600)"
                );
            }
            let token = crate::ops::reader::text(token_file)?;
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
        Command::License => {
            println!("Source code: {}\n", config::source_url());
            print!("{}", config::LICENSE_TEXT);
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
                backups::offline::restore_with_bindings(root, backup, sha256, confirm, true)
            } else {
                backups::offline::restore(root, backup, sha256, confirm)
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
