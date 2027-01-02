//! Stop only while the task ledger is idle, then snapshot the offline database.
use crate::{
    config::{Layout, PanelConfig},
    ops::write_atomic,
    tasks,
};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use std::{
    fs::{self, OpenOptions},
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    path::PathBuf,
    process::Command,
    time::Duration,
};

/// Probe the actual local listener. A bound public DNS name may lead to a
/// reverse proxy (or even another node), so it is only used in the Host header.
pub(super) fn print_probe(layout: &Layout) -> Result<()> {
    let cfg = PanelConfig::load(&layout.config_path())?;
    cfg.check_entrance()?;
    let mut address = cfg.listen.parse::<SocketAddr>()?;
    ensure!(address.port() != 0, "invalid panel port");
    let login = cfg.login_origin(address);
    if address.ip().is_unspecified() {
        address.set_ip(if address.is_ipv4() {
            Ipv4Addr::LOCALHOST.into()
        } else {
            Ipv6Addr::LOCALHOST.into()
        });
    }
    let host = if cfg.bind_domain_enabled {
        ensure!(
            crate::config::valid_bind_domain(&cfg.bind_domain),
            "invalid panel domain"
        );
        cfg.bind_domain.as_str()
    } else {
        "localhost"
    };
    let scheme = if cfg.tls_enabled { "https" } else { "http" };
    let origin = format!("{scheme}://{address}").replace('%', "%25");
    // The values are whitespace-free. The installer reads them as data,
    // without evaluating shell code or logging the private entrance.
    println!(
        "{} {} {origin} {host} {login}",
        address.port(),
        cfg.entrance
    );
    Ok(())
}

pub(super) fn path(layout: &Layout, id: &str, ext: &str) -> PathBuf {
    layout.recovery_dir.join(format!("panel-update-{id}.{ext}"))
}

pub(super) fn prepare(layout: &Layout, id: &str) -> Result<()> {
    // The download may take minutes. Leave the panel available until switching.
    // A short writer reservation closes the gap between the last check and
    // systemd stopping the old process. The updater is in its own unit.
    {
        let mut database = Connection::open_with_flags(
            layout.db_path(),
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        database.busy_timeout(Duration::from_secs(5))?;
        let tx = database.transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure!(tasks::running_count(&tx)? == 0, "panel tasks are running");
        super::space::estimate(layout, &tx, None)?.check()?;
        let result = Command::new("systemctl")
            .args(["stop", "armilore.service"])
            .env_clear()
            .env(
                "PATH",
                "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            )
            .env("HOME", "/root")
            .env("LANG", "C.UTF-8")
            .env("LC_ALL", "C.UTF-8")
            .status()?;
        ensure!(result.success(), "cannot stop the panel service");
    }
    let _stopped = layout.lock_service()?;
    save_recovery(layout, id)
}

fn save_recovery(layout: &Layout, id: &str) -> Result<()> {
    let dest = path(layout, id, "sqlite");
    let config_copy = path(layout, id, "json");
    let temp = layout.recovery_dir.join(format!(".snapshot-{id}"));
    let result = (|| -> Result<()> {
        let database = Connection::open_with_flags(
            layout.db_path(),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        database.busy_timeout(Duration::from_secs(5))?;
        database.execute(
            "VACUUM INTO ?1",
            [temp.to_str().context("invalid recovery path")?],
        )?;
        let copy = Connection::open_with_flags(
            &temp,
            rusqlite::OpenFlags::default() | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        copy.execute_batch("PRAGMA journal_mode=DELETE;")?;
        let integrity: String = copy.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
        ensure!(
            integrity == "ok",
            "database snapshot failed the integrity check"
        );
        drop(copy);
        OpenOptions::new().write(true).open(&temp)?.sync_all()?;
        let config = layout.config_path();
        crate::config::PanelConfig::load(&config)?;
        write_atomic(&config_copy, &crate::ops::reader::bytes(config)?)?;
        fs::rename(&temp, dest)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
        let _ = fs::remove_file(config_copy);
    }
    result
}
