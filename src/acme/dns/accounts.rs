//! DNS credentials are bound to the row and provider, including accounts
//! carried forward from releases that stored the JSON directly.
use super::credential;
use crate::config::Layout;
use crate::credentials::{PREFIX, Store};
use crate::state::AppState;
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

pub(crate) fn seal_legacy(state: &AppState) -> Result<()> {
    state.db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let rows = {
            let mut query = tx.prepare(
                "SELECT id,provider,credentials_json FROM acme_dns_providers
                 WHERE substr(credentials_json,1,length(?1))<>?1",
            )?;
            let rows = query.query_map([PREFIX], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (id, provider, raw) in rows {
            let sealed = Store::Dns.seal(&state.layout, id, &provider, &raw)?;
            tx.execute(
                "UPDATE acme_dns_providers SET credentials_json=?1 WHERE id=?2",
                params![sealed, id],
            )?;
        }
        tx.commit()?;
        Ok(())
    })
}

pub(crate) fn load(conn: &Connection, layout: &Layout, id: i64) -> Result<(String, Value)> {
    let (provider, sealed): (String, String) = conn.query_row(
        "SELECT provider,credentials_json FROM acme_dns_providers WHERE id=?1",
        [id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let raw = Store::Dns.open(layout, id, &provider, &sealed)?;
    let value: Value = serde_json::from_str(&raw).context("invalid stored DNS credentials")?;
    ensure!(value.is_object(), "invalid DNS credentials");
    Ok((provider, value))
}

pub(crate) fn save(
    state: &AppState,
    id: Option<i64>,
    name: &str,
    provider: &str,
    input: &Value,
) -> Result<i64> {
    ensure!(
        !name.is_empty() && name.len() <= 80 && !name.chars().any(char::is_control),
        "invalid DNS account name"
    );
    let required: &[&str] = match provider {
        "cloudflare" => &["api_token"],
        "aliyun" => &["access_key_id", "access_key_secret"],
        "dnspod" => &["secret_id", "secret_key"],
        "huaweicloud" => &["access_key", "secret_key"],
        "route53" => &["access_key_id", "secret_access_key"],
        "godaddy" => &["api_token"],
        "namecheap" => &["api_user", "api_key", "client_ip", "zone"],
        "porkbun" => &["api_key", "secret_api_key", "zone"],
        "clouddns" => &["client_id", "email", "password", "zone"],
        "baidu" => &["access_key", "secret_key", "zone"],
        "volcengine" => &["access_key", "secret_key", "zone", "zid"],
        "powerdns" => &["endpoint", "api_key", "server_id", "zone"],
        "westcn" => &["username", "api_password", "zone"],
        "webhook" => &["endpoint", "api_token", "zone"],
        _ => bail!("unsupported DNS provider"),
    };
    let fields = input
        .as_object()
        .context("DNS credentials must be an object")?;
    state.db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let (id, mut credentials) = if let Some(id) = id {
            let (stored, value) = load(&tx, &state.layout, id)?;
            ensure!(provider == stored, "cannot change DNS provider");
            let busy: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM acme_orders
                 WHERE dns_provider_id=?1 AND status='issuing')",
                [id],
                |row| row.get(0),
            )?;
            ensure!(!busy, "DNS account is in use by an active order");
            (id, value)
        } else {
            // Reserve the id for authenticated encryption before storing any secrets.
            tx.execute(
                "INSERT INTO acme_dns_providers(name,provider,created_at) VALUES(?1,?2,?3)",
                params![name, provider, jiff::Timestamp::now().as_second()],
            )?;
            (tx.last_insert_rowid(), json!({}))
        };
        for (field, raw) in fields {
            let key = field.as_str();
            let zone = key == "zone_id" && matches!(provider, "cloudflare" | "route53");
            ensure!(
                zone || required.contains(&key),
                "unexpected DNS credential field"
            );
            let value = raw.as_str().context("invalid DNS credential type")?.trim();
            if value.is_empty() {
                continue;
            }
            ensure!(
                value.len() <= 4096 && value.bytes().all(|b| b.is_ascii_graphic()),
                "invalid DNS credential format"
            );
            if zone {
                ensure!(
                    value.bytes().all(|b| b.is_ascii_alphanumeric()),
                    "invalid zone ID"
                );
            }
            if key == "endpoint" && credentials[key].as_str() != Some(value) {
                let secret = if provider == "webhook" {
                    "api_token"
                } else {
                    "api_key"
                };
                credential(input, secret)?;
            }
            credentials[key] = Value::String(value.to_owned());
        }
        for field in required {
            credential(&credentials, field)?;
        }
        if super::external::PROVIDERS.contains(&provider) {
            super::external::validate(provider, &credentials)?;
        }
        let sealed = Store::Dns.seal(
            &state.layout,
            id,
            provider,
            &serde_json::to_string(&credentials)?,
        )?;
        tx.execute(
            "UPDATE acme_dns_providers SET name=?1,credentials_json=?2 WHERE id=?3",
            params![name, sealed, id],
        )?;
        tx.commit()?;
        Ok(id)
    })
}
