//! Master ↔ Agent mTLS federated execution protocol: per-node PKI ([`pki`]), remote
//! `armilore agent` mTLS RPC daemon ([`server`]), and Master RPC client ([`client`]).

pub mod client;
mod files;
pub mod pki;
pub mod server;

use crate::state::AppState;
use anyhow::{Result, ensure};
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use ring::rand::{SecureRandom, SystemRandom};
use std::fs;

const PREFIX: &str = "sealed1:";

fn credentials_key(layout: &crate::config::Layout, create: bool) -> Result<LessSafeKey> {
    let path = layout.cert_dir().join("agent-storage.key");
    if create && !path.try_exists()? {
        let mut key = [0u8; 32];
        SystemRandom::new()
            .fill(&mut key)
            .map_err(|_| anyhow::anyhow!("agent key generation failed"))?;
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        use std::io::Write;
        let mut out = options.open(&path)?;
        out.write_all(&key)?;
        out.sync_all()?;
    }
    let meta = path.symlink_metadata()?;
    ensure!(
        meta.is_file() && meta.len() == 32,
        "invalid agent credentials key"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        ensure!(
            meta.permissions().mode() & 0o077 == 0,
            "agent credentials key must be owner-only"
        );
    }
    let key = UnboundKey::new(&AES_256_GCM, &fs::read(path)?)
        .map_err(|_| anyhow::anyhow!("invalid agent storage key"))?;
    Ok(LessSafeKey::new(key))
}

pub fn seal(state: &AppState, id: i64, field: &str, value: &str) -> Result<String> {
    if value.is_empty() || value.starts_with(PREFIX) {
        return Ok(value.into());
    }
    let key = credentials_key(&state.layout, true)?;
    let mut nonce = [0u8; 12];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| anyhow::anyhow!("cannot generate agent nonce"))?;
    let mut data = value.as_bytes().to_vec();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce),
        Aad::from(format!("agent:{id}:{field}").as_bytes()),
        &mut data,
    )
    .map_err(|_| anyhow::anyhow!("cannot protect agent credentials"))?;
    Ok(format!(
        "{PREFIX}{}{}",
        hex::encode(nonce),
        hex::encode(data)
    ))
}

pub fn unseal(state: &AppState, id: i64, field: &str, value: &str) -> Result<String> {
    unseal_at(&state.layout, id, field, value)
}

fn unseal_at(layout: &crate::config::Layout, id: i64, field: &str, value: &str) -> Result<String> {
    let Some(encoded) = value.strip_prefix(PREFIX) else {
        return Ok(value.into());
    };
    let mut bytes = hex::decode(encoded)?;
    ensure!(bytes.len() >= 28, "invalid stored agent credentials");
    let (nonce, body) = bytes.split_at_mut(12);
    let nonce = Nonce::try_assume_unique_for_key(nonce)
        .map_err(|_| anyhow::anyhow!("invalid credential nonce"))?;
    let plain = credentials_key(layout, false)?
        .open_in_place(
            nonce,
            Aad::from(format!("agent:{id}:{field}").as_bytes()),
            body,
        )
        .map_err(|_| {
            anyhow::anyhow!("cannot unlock agent credentials; check the panel key or enroll again")
        })?;
    Ok(std::str::from_utf8(plain)?.to_owned())
}

/// Only sealed credentials from this installation can be carried across an
/// offline restore. A snapshot is never a source of enrollment credentials.
pub(crate) fn verify_current_binding(
    layout: &crate::config::Layout,
    id: i64,
    token: &str,
    hash: &str,
    key: &str,
    cert: &str,
) -> Result<()> {
    ensure!(
        token.starts_with(PREFIX) && key.starts_with(PREFIX),
        "node #{id} has unprotected credentials"
    );
    let plain = unseal_at(layout, id, "token", token)?;
    ensure!(
        !plain.is_empty() && crate::auth::sha256_hex(&plain) == hash,
        "node #{id} token mismatch"
    );
    let private = unseal_at(layout, id, "key", key)?;
    crate::tls::check_site_pair(cert, &private, &[])?;
    Ok(())
}

// First startup after upgrade. No secret values are logged or sent back to the UI.
pub fn protect_existing(state: &AppState) -> Result<()> {
    state.db.with_conn(|c|{
        let mut q=c.prepare("SELECT node_id,token_plain,client_key_pem FROM node_agent_tokens
            WHERE (token_plain<>'' AND token_plain NOT LIKE 'sealed1:%') OR client_key_pem NOT LIKE 'sealed1:%' OR server_key_pem<>''")?;
        let rows=q.query_map([],|r| Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        drop(q);
        if rows.is_empty(){return Ok(());}
        let tx=c.unchecked_transaction()?;
        for (id,token,key) in rows{
            tx.execute("UPDATE node_agent_tokens SET token_plain=?1, client_key_pem=?2,server_key_pem='' WHERE node_id=?3",
                rusqlite::params![seal(state,id,"token",&token)?,seal(state,id,"key",&key)?,id])?;
        }
        tx.commit()?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::CatalogService;
    use crate::config::{Layout, PanelConfig};
    use crate::db::Database;
    use crate::telemetry::TelemetryService;
    use std::sync::{Arc, RwLock};

    #[tokio::test]
    async fn seal_and_unseal_enforce_aead_integrity_and_aad_binding() {
        let root =
            std::env::temp_dir().join(format!("armilore-seal-{}", uuid::Uuid::new_v4().simple()));
        let layout = Layout::new(&root);
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        let state = AppState {
            layout: layout.clone(),
            config: Arc::new(RwLock::new(PanelConfig::default())),
            db: db.clone(),
            telemetry: TelemetryService::new(db.clone()).expect("telemetry initialization"),
            catalog: CatalogService::new(root.join("apps"), root.clone(), db),
            dev_mode: true,
            tls_active: false,
            full_host_access: false,
        };

        let sealed = seal(&state, 42, "token", "aagt_super_secret_token").unwrap();
        assert!(sealed.starts_with(PREFIX));
        assert_eq!(
            unseal(&state, 42, "token", &sealed).unwrap(),
            "aagt_super_secret_token"
        );
        // Wrong node_id or wrong field label MUST fail AEAD AAD check.
        assert!(unseal(&state, 99, "token", &sealed).is_err());
        assert!(unseal(&state, 42, "key", &sealed).is_err());
        // Tampered ciphertext MUST fail tag check.
        let mut tampered = sealed.clone();
        tampered.pop();
        tampered.push(if sealed.ends_with('0') { '1' } else { '0' });
        assert!(unseal(&state, 42, "token", &tampered).is_err());

        let _ = fs::remove_dir_all(&root);
    }
}
