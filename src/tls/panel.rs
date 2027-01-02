//! Panel HTTPS uses one live listener and a durable copy for the next restart.
//! A library binding follows the certificate ID across ACME renewals.
use super::{CertificatePair, check_site_pair, generate_self_signed_20y, restrict_existing_key};
use crate::{
    config::{Layout, PanelConfig},
    db::Database,
    ops::FileBackup,
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use axum_server::tls_rustls::RustlsConfig;
use rusqlite::{Connection, OptionalExtension, params};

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

fn bind(c: &Connection, pair: &CertificatePair, binding: Option<i64>, mode: &str) -> Result<()> {
    let source = if mode == "self_signed" {
        "self_signed"
    } else {
        "manual"
    };
    let id = match binding {
        Some(id) => id,
        None => {
            // Reuse the same uploaded pair, without changing a different chain
            // that might already have been deployed to websites.
            let existing = c
                .query_row(
                    "SELECT id FROM certificates WHERE fingerprint=?1 AND source=?2
                     AND trim(cert_pem,char(9,10,13,32))=?3 AND trim(key_pem,char(9,10,13,32))=?4
                     ORDER BY bound_panel DESC,id DESC LIMIT 1",
                    params![
                        pair.leaf.fingerprint,
                        source,
                        pair.cert_pem.trim(),
                        pair.key_pem.trim()
                    ],
                    |r| r.get(0),
                )
                .optional()?;
            match existing {
                Some(id) => id,
                None => pair.insert(c, source, "", "")?,
            }
        }
    };
    c.execute(
        "UPDATE certificates SET bound_panel=0 WHERE bound_panel<>0 AND id<>?1",
        [id],
    )?;
    let rows = c.execute(
        "UPDATE certificates SET bound_panel=1 WHERE id=?1 AND fingerprint=?2
           AND trim(cert_pem,char(9,10,13,32))=?3 AND trim(key_pem,char(9,10,13,32))=?4",
        params![
            id,
            pair.leaf.fingerprint,
            pair.cert_pem.trim(),
            pair.key_pem.trim()
        ],
    )?;
    ensure!(rows == 1, "certificate changed during panel deployment");
    Ok(())
}

pub(crate) async fn listener(
    layout: &Layout,
    cfg: &PanelConfig,
    db: &Database,
    hosts: Vec<String>,
) -> Result<RustlsConfig> {
    let (cert, key) = (layout.panel_cert_path(), layout.panel_key_path());
    restrict_existing_key(&key)?;
    if cert.try_exists()? && key.try_exists()? {
        let pair = CertificatePair::parse(
            crate::ops::reader::text(cert)?,
            crate::ops::reader::text(key)?,
        )?;
        let tls = tls_config(&pair).await?;
        db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            // A renewal can save the next leaf before an interrupted deployment.
            // Retain its library binding so the ACME worker can resume on restart.
            let current = tx.query_row(
                "SELECT id FROM certificates c WHERE bound_panel=1 AND
                   ((fingerprint=?1 AND trim(cert_pem,char(9,10,13,32))=?2 AND trim(key_pem,char(9,10,13,32))=?3)
                    OR (source='acme' AND EXISTS(
                     SELECT 1 FROM acme_orders WHERE certificate_id=c.id AND status IN ('deploying','deploy_error')
                   ))) ORDER BY fingerprint=?1 DESC LIMIT 1",
                params![pair.leaf.fingerprint, pair.cert_pem.trim(), pair.key_pem.trim()], |r| r.get::<_,i64>(0),
            ).optional()?;
            if let Some(id) = current {
                tx.execute("UPDATE certificates SET bound_panel=0 WHERE bound_panel<>0 AND id<>?1", [id])?;
            } else {
                bind(&tx, &pair, None, &cfg.cert_mode)?;
            }
            tx.commit()?;
            Ok(())
        })?;
        return Ok(tls);
    }
    ensure!(
        cfg.cert_mode == "self_signed",
        "custom panel certificate or private key is missing"
    );
    let generated = generate_self_signed_20y(&local_names(cfg, hosts))?;
    let tls = tls_config(&generated).await?;
    let mut backup = FileBackup::capture_optional(&[&cert, &key])?;
    let result = db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        bind(&tx, &generated, None, "self_signed")?;
        backup.apply_writes(&[
            (&cert, generated.cert_pem.as_bytes()),
            (&key, generated.key_pem.as_bytes()),
        ])?;
        tx.commit()?;
        Ok(())
    });
    if let Err(err) = result {
        backup
            .rollback()
            .with_context(|| format!("could not write panel certificate: {err}"))?;
        return Err(err);
    }
    Ok(tls)
}

async fn tls_config(pair: &CertificatePair) -> Result<RustlsConfig> {
    Ok(RustlsConfig::from_pem(
        pair.cert_pem.as_bytes().to_vec(),
        pair.key_pem.as_bytes().to_vec(),
    )
    .await?)
}

pub(crate) struct Prepared {
    pub pair: CertificatePair,
    tls: RustlsConfig,
    binding: Option<i64>,
    pub mode: &'static str,
}

impl Prepared {
    pub async fn generate(state: &AppState, mut hosts: Vec<String>) -> Result<Self> {
        ensure!(
            hosts.len() <= 100 && hosts.iter().all(|h| h.len() <= 253),
            "invalid certificate names"
        );
        hosts.extend(state.telemetry.snapshot().host.ips.iter().cloned());
        let pair = {
            let cfg = state
                .config
                .read()
                .map_err(|_| anyhow::anyhow!("config lock"))?;
            generate_self_signed_20y(&local_names(&cfg, hosts))?
        };
        Ok(Self {
            tls: tls_config(&pair).await?,
            pair,
            binding: None,
            mode: "self_signed",
        })
    }

    pub async fn upload(state: &AppState, cert: String, key: String) -> Result<Self> {
        ensure!(
            cert.len() <= 256 * 1024 && key.len() <= 64 * 1024,
            "panel certificate is too large"
        );
        Self::prepare(state, CertificatePair::parse(cert, key)?, None, false).await
    }

    pub async fn prepare(
        state: &AppState,
        pair: CertificatePair,
        binding: Option<i64>,
        self_signed: bool,
    ) -> Result<Self> {
        pair.ensure_current()?;
        ensure!(
            !pair.leaf.is_staging(),
            "staging certificate cannot be used for the panel"
        );
        {
            let cfg = state
                .config
                .read()
                .map_err(|_| anyhow::anyhow!("config lock"))?;
            if cfg.bind_domain_enabled {
                check_site_pair(&pair.cert_pem, &pair.key_pem, panel_names(&cfg))?;
            }
        }
        Ok(Self {
            tls: tls_config(&pair).await?,
            pair,
            binding,
            mode: if self_signed { "self_signed" } else { "custom" },
        })
    }

    pub async fn library(state: &AppState, id: i64, expected: Option<&str>) -> Result<Self> {
        let (cert, key, fingerprint, staging, self_signed): (String, String, String, bool, bool) = state.db.with_conn(|c| {
            c.query_row(
                "SELECT cert_pem,key_pem,fingerprint,instr(lower(issuer),'letsencrypt_staging')>0 OR EXISTS(
                   SELECT 1 FROM acme_orders o JOIN acme_accounts a ON a.id=o.account_id
                   WHERE o.certificate_id=c.id AND a.provider='letsencrypt_staging'
                 ),source='self_signed' FROM certificates c WHERE id=?1",
                [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            ).optional()?.context("certificate changed or no longer exists")
        })?;
        ensure!(!staging, "staging certificate cannot be used for the panel");
        let pair = CertificatePair::parse(cert, key)?;
        ensure!(
            pair.leaf.fingerprint == fingerprint
                && expected.is_none_or(|value| value == fingerprint),
            "certificate fingerprint changed"
        );
        Self::prepare(state, pair, Some(id), self_signed).await
    }

    /// Caller holds the access lock. No await between writing the files,
    /// committing the binding and switching the listener for new connections.
    pub fn install(&self, state: &AppState) -> Result<()> {
        self.install_with(state, |_| Ok(()))
    }

    pub fn install_with(
        &self,
        state: &AppState,
        update: impl FnOnce(&Connection) -> Result<()>,
    ) -> Result<()> {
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
        restrict_existing_key(&key)?;
        let mut backup = FileBackup::capture_optional(&[&cert, &key, &path])?;
        let result = state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            update(&tx)?;
            bind(&tx, &self.pair, self.binding, self.mode)?;
            backup.apply_writes(&[
                (&cert, self.pair.cert_pem.as_bytes()),
                (&key, self.pair.key_pem.as_bytes()),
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
    let prepared = Prepared::library(state, id, Some(&expected)).await?;
    // An issuer may change the intermediate chain without changing the leaf.
    // Check both complete files, including the key, before skipping a retry.
    if crate::ops::reader::text(state.layout.panel_cert_path())
        .is_ok_and(|cert| cert == prepared.pair.cert_pem)
        && crate::ops::reader::text(state.layout.panel_key_path())
            .is_ok_and(|key| key == prepared.pair.key_pem)
    {
        return Ok(false);
    }
    prepared.install(state)?;
    Ok(true)
}

/// Never return a stored private key to an API caller.
pub(crate) fn current_pair(layout: &Layout, names: &[String]) -> Result<(String, String)> {
    let cert = crate::ops::reader::text(layout.panel_cert_path())?;
    let key = crate::ops::reader::text(layout.panel_key_path())?;
    let fingerprint = check_site_pair(&cert, &key, names)?;
    Ok((cert, fingerprint))
}
