//! Panel HTTPS uses one live listener and a durable copy for the next restart.
//! A library binding follows the certificate ID across ACME renewals.
use super::{certificate_dates, check_site_pair, generate_self_signed_20y};
use crate::{
    config::{Layout, PanelConfig},
    ops::FileBackup,
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use axum_server::tls_rustls::RustlsConfig;
use jiff::Timestamp;
use rusqlite::{OptionalExtension, params};
use std::fs;

fn panel_names(cfg: &PanelConfig) -> &[String] {
    if cfg.bind_domain_enabled {
        std::slice::from_ref(&cfg.bind_domain)
    } else {
        &[]
    }
}

fn local_names(cfg: &PanelConfig, mut hosts: Vec<String>) -> Vec<String> {
    hosts.push("::1".into());
    if !cfg.system_ip.is_empty()
        && crate::config::valid_system_ip(&cfg.system_ip)
        && !hosts.contains(&cfg.system_ip)
    {
        hosts.push(cfg.system_ip.clone());
    }
    hosts.extend_from_slice(panel_names(cfg));
    hosts
}

/// Earlier installations created keys with the service umask. Atomic writes
/// preserve existing permissions, so restrict the old inode before replacing it.
fn restrict_key(layout: &Layout) -> Result<()> {
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let key = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(layout.panel_key_path())?;
        if key.metadata()?.permissions().mode() & 0o777 != 0o600 {
            key.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
    }
    Ok(())
}

pub(crate) async fn listener(
    layout: &Layout,
    cfg: &PanelConfig,
    hosts: Vec<String>,
) -> Result<RustlsConfig> {
    let (cert, key) = (layout.panel_cert_path(), layout.panel_key_path());
    if cert.try_exists()? && key.try_exists()? {
        restrict_key(layout)?;
        return Ok(RustlsConfig::from_pem_file(cert, key).await?);
    }
    ensure!(
        cfg.cert_mode == "self_signed",
        "custom panel certificate or private key is missing"
    );
    let generated = generate_self_signed_20y(&local_names(cfg, hosts))?;
    let tls = RustlsConfig::from_pem(
        generated.cert_pem.as_bytes().to_vec(),
        generated.key_pem.as_bytes().to_vec(),
    )
    .await?;
    let mut backup = FileBackup::capture_optional(&[&cert, &key])?;
    if key.exists() {
        restrict_key(layout)?;
    }
    if let Err(err) = backup.apply_writes(&[
        (&cert, generated.cert_pem.as_bytes()),
        (&key, generated.key_pem.as_bytes()),
    ]) {
        backup
            .rollback()
            .with_context(|| format!("could not write panel certificate: {err}"))?;
        return Err(err);
    }
    Ok(tls)
}

pub(crate) struct Prepared {
    cert: String,
    key: String,
    tls: RustlsConfig,
    binding: Option<i64>,
    pub mode: &'static str,
    pub fingerprint: String,
    pub not_after: i64,
    pub sans: Vec<String>,
}

impl Prepared {
    pub async fn generate(state: &AppState, mut hosts: Vec<String>) -> Result<Self> {
        ensure!(
            hosts.len() <= 100 && hosts.iter().all(|h| h.len() <= 253),
            "invalid certificate names"
        );
        hosts.extend(state.telemetry.snapshot().host.ips.iter().cloned());
        let generated = {
            let cfg = state
                .config
                .read()
                .map_err(|_| anyhow::anyhow!("config lock"))?;
            generate_self_signed_20y(&local_names(&cfg, hosts))?
        };
        let tls = RustlsConfig::from_pem(
            generated.cert_pem.as_bytes().to_vec(),
            generated.key_pem.as_bytes().to_vec(),
        )
        .await?;
        Ok(Self {
            cert: generated.cert_pem,
            key: generated.key_pem,
            tls,
            binding: None,
            mode: "self_signed",
            fingerprint: generated.fingerprint,
            not_after: generated.not_after,
            sans: generated.sans,
        })
    }

    pub async fn upload(state: &AppState, cert: String, key: String) -> Result<Self> {
        ensure!(
            cert.len() <= 256 * 1024 && key.len() <= 64 * 1024,
            "panel certificate is too large"
        );
        let fingerprint = {
            let cfg = state
                .config
                .read()
                .map_err(|_| anyhow::anyhow!("config lock"))?;
            check_site_pair(&cert, &key, panel_names(&cfg))?
        };
        let (from, to) = certificate_dates(&cert).await?;
        ensure!(
            (from..to).contains(&Timestamp::now().as_second()),
            "certificate is not currently valid"
        );
        let tls = RustlsConfig::from_pem(cert.as_bytes().to_vec(), key.as_bytes().to_vec()).await?;
        Ok(Self {
            cert,
            key,
            tls,
            binding: None,
            mode: "custom",
            fingerprint,
            not_after: to,
            sans: Vec::new(),
        })
    }

    pub async fn library(state: &AppState, id: i64, expected: &str) -> Result<Self> {
        let (cert, key, staging): (String, String, bool) = state.db.with_conn(|c| {
            c.query_row(
                "SELECT cert_pem,key_pem,source='acme' AND instr(lower(issuer),'letsencrypt_staging')>0
                 FROM certificates WHERE id=?1 AND fingerprint=?2",
                params![id, expected],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .context("certificate changed or no longer exists")
        })?;
        ensure!(!staging, "staging certificate cannot be used for the panel");
        let mut prepared = Self::upload(state, cert, key).await?;
        ensure!(
            prepared.fingerprint == expected,
            "certificate fingerprint changed"
        );
        prepared.binding = Some(id);
        Ok(prepared)
    }

    /// Caller holds the access lock. No await between writing the files,
    /// committing the binding and switching the listener for new connections.
    pub fn install(&self, state: &AppState) -> Result<()> {
        let layout = &state.layout;
        let mut guard = state
            .config
            .write()
            .map_err(|_| anyhow::anyhow!("config lock"))?;
        let mut next = guard.clone();
        next.cert_mode = self.mode.into();
        let config = serde_json::to_vec_pretty(&next)?;
        let (cert, key, path) = (
            layout.panel_cert_path(),
            layout.panel_key_path(),
            layout.config_path(),
        );
        let mut backup = FileBackup::capture_optional(&[&cert, &key, &path])?;
        if key.exists() {
            restrict_key(layout)?;
        }
        let result = state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "UPDATE certificates SET bound_panel=0 WHERE bound_panel<>0",
                [],
            )?;
            if let Some(id) = self.binding {
                let rows = tx.execute(
                    "UPDATE certificates SET bound_panel=1 WHERE id=?1 AND fingerprint=?2",
                    params![id, self.fingerprint],
                )?;
                ensure!(rows == 1, "certificate changed during panel deployment");
            }
            backup.apply_writes(&[
                (&cert, self.cert.as_bytes()),
                (&key, self.key.as_bytes()),
                (&path, &config),
            ])?;
            tx.commit()?;
            Ok(())
        });
        if let Err(err) = result {
            backup
                .rollback()
                .with_context(|| format!("could not install panel certificate: {err}"))?;
            return Err(err);
        }
        *guard = next;
        if let Some(listener) = &state.panel_tls {
            listener.reload_from_config(self.tls.get_inner());
        }
        Ok(())
    }
}

pub(crate) async fn renew(state: &AppState, id: i64) -> Result<bool> {
    let bound = || {
        state.db.with_conn(|c| {
            Ok(c.query_row(
                "SELECT fingerprint FROM certificates WHERE id=?1 AND bound_panel=1",
                [id],
                |r| r.get::<_, String>(0),
            )
            .optional()?)
        })
    };
    if bound()?.is_none() {
        return Ok(false);
    }
    let _guard = crate::update::lock_access_change(state)?;
    // The user could have switched bindings just before we acquired the lock.
    let Some(expected) = bound()? else {
        return Ok(false);
    };
    if current_pair(&state.layout, &[]).is_ok_and(|(_, fp)| fp == expected) {
        return Ok(false);
    }
    let prepared = Prepared::library(state, id, &expected).await?;
    prepared.install(state)?;
    Ok(true)
}

/// Never return a stored private key to an API caller.
pub(crate) fn current_pair(layout: &Layout, names: &[String]) -> Result<(String, String)> {
    let cert = fs::read_to_string(layout.panel_cert_path())?;
    let key = fs::read_to_string(layout.panel_key_path())?;
    let fingerprint = check_site_pair(&cert, &key, names)?;
    Ok((cert, fingerprint))
}
