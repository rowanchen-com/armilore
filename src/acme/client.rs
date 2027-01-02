//! RFC 8555 ACME order execution engine: directory discovery, account registration,
//! HTTP-01 webroot / DNS-01 TXT verification, CSR finalization, PEM storage, and renewal.

use super::jws::AcmeKey;
use super::{dns, http_challenge::ChallengeFile, orders::stage};
use crate::http_client::{self, HttpRequest};
use crate::state::AppState;
use anyhow::{Context, Result, bail, ensure};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jiff::Timestamp;
use rcgen::{CertificateParams, DistinguishedName};
use rusqlite::params;
use serde_json::{Value, json};
use std::time::Duration;

pub const DIRECTORY_LETSENCRYPT: &str = "https://acme-v02.api.letsencrypt.org/directory";
pub const DIRECTORY_LETSENCRYPT_STAGING: &str =
    "https://acme-staging-v02.api.letsencrypt.org/directory";
pub const DIRECTORY_ZEROSSL: &str = "https://acme.zerossl.com/v2/DV90";

pub fn directory_for_provider(provider: &str) -> Result<&'static str> {
    match provider.trim().to_ascii_lowercase().as_str() {
        "letsencrypt" => Ok(DIRECTORY_LETSENCRYPT),
        "letsencrypt_staging" => Ok(DIRECTORY_LETSENCRYPT_STAGING),
        "zerossl" => Ok(DIRECTORY_ZEROSSL),
        "google" => Ok("https://dv.acme-v02.api.pki.goog/directory"),
        "buypass" => bail!("Buypass Go SSL has discontinued issuance"),
        other => bail!("unsupported ACME CA provider: {other}"),
    }
}

// Error bodies and authorization documents can contain tokens and account
// identifiers. Persist only the ACME problem type, never the raw response.
fn problem(value: &Value) -> &str {
    let entry = value["challenges"]
        .as_array()
        .and_then(|rows| {
            rows.iter()
                .find_map(|row| row.get("error").filter(|e| e.is_object()))
        })
        .or_else(|| value.get("error"))
        .unwrap_or(value);
    entry["type"]
        .as_str()
        .and_then(|s| s.strip_prefix("urn:ietf:params:acme:error:"))
        .filter(|s| !s.is_empty() && s.len() <= 64 && s.bytes().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or("ACME request rejected")
}

fn response_problem(bytes: &[u8]) -> String {
    let value = serde_json::from_slice(bytes).unwrap_or(Value::Null);
    problem(&value).to_owned()
}

fn request(method: &str, url: &str) -> Result<HttpRequest> {
    ensure!(
        http_client::public_endpoint(url)?.scheme() == "https",
        "ACME requires public HTTPS"
    );
    let mut req = HttpRequest::new(method, url);
    req.block_private_ips = true;
    req.max_response_bytes = 1024 * 1024;
    Ok(req)
}

struct AcmeSession {
    key: AcmeKey,
    nonce_url: String,
    new_account_url: String,
    new_order_url: String,
    nonce: String,
    kid: String,
}

impl AcmeSession {
    async fn connect(
        directory_url: &str,
        key: AcmeKey,
        email: &str,
        saved_kid: &str,
        eab_kid: &str,
        eab_hmac: &str,
    ) -> Result<Self> {
        let dir_resp = http_client::send(&request("GET", directory_url)?).await?;
        ensure!(
            dir_resp.status == 200,
            "ACME directory HTTP {}: {}",
            dir_resp.status,
            response_problem(&dir_resp.body)
        );
        let dir: Value = serde_json::from_slice(&dir_resp.body)?;
        let nonce_url = dir["newNonce"]
            .as_str()
            .context("ACME directory missing newNonce")?
            .to_string();
        let new_account_url = dir["newAccount"]
            .as_str()
            .context("ACME directory missing newAccount")?
            .to_string();
        let new_order_url = dir["newOrder"]
            .as_str()
            .context("ACME directory missing newOrder")?
            .to_string();

        let nonce_resp = http_client::send(&request("HEAD", &nonce_url)?).await?;
        let nonce = nonce_resp
            .header("replay-nonce")
            .context("ACME server did not return replay-nonce")?
            .to_string();

        let mut session = Self {
            key,
            nonce_url,
            new_account_url,
            new_order_url,
            nonce,
            kid: saved_kid.to_string(),
        };

        if session.kid.is_empty() {
            let mut acct_payload = json!({
                "termsOfServiceAgreed": true,
                "contact": [format!("mailto:{email}")]
            });
            if !eab_kid.trim().is_empty() && !eab_hmac.trim().is_empty() {
                acct_payload["externalAccountBinding"] =
                    session
                        .key
                        .build_eab(&session.new_account_url, eab_kid, eab_hmac)?;
            }
            let resp = session
                .signed_post(&session.new_account_url.clone(), false, Some(&acct_payload))
                .await?;
            ensure!(
                resp.status == 200 || resp.status == 201,
                "ACME newAccount failed ({}): {}",
                resp.status,
                response_problem(&resp.body)
            );
            session.kid = resp
                .header("location")
                .context("ACME newAccount missing Location header")?
                .to_string();
        }
        Ok(session)
    }

    async fn refresh_nonce(&mut self) -> Result<()> {
        let resp = http_client::send(&request("HEAD", &self.nonce_url)?).await?;
        self.nonce = resp
            .header("replay-nonce")
            .context("ACME replay-nonce missing")?
            .to_string();
        Ok(())
    }

    async fn signed_post(
        &mut self,
        url: &str,
        use_kid: bool,
        payload: Option<&Value>,
    ) -> Result<http_client::HttpResponse> {
        for attempt in 0..2 {
            let kid = if use_kid {
                Some(self.kid.as_str())
            } else {
                None
            };
            let body = self.key.sign_jws(url, &self.nonce, kid, payload)?;
            let req = request("POST", url)?
                .header("Content-Type", "application/jose+json")
                .body(body);
            let resp = http_client::send(&req).await?;
            if let Some(next_nonce) = resp.header("replay-nonce") {
                self.nonce = next_nonce.to_string();
            } else {
                let _ = self.refresh_nonce().await;
            }
            if resp.status == 400 && resp.text().contains("badNonce") && attempt == 0 {
                continue;
            }
            return Ok(resp);
        }
        bail!("ACME request failed after badNonce retry")
    }
}

/// Local propagation timeouts do not invalidate a manual ACME authorization.
#[derive(Debug)]
pub(super) struct PendingTxt;
impl std::fmt::Display for PendingTxt {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Manual TXT verification pending")
    }
}

pub(super) async fn issue(state: &AppState, order_id: i64, task_id: i64) -> Result<Option<i64>> {
    let (options, manual): (String, String) = state.db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT options_json,manual_json FROM acme_orders WHERE id=?1 AND last_task_id=?2",
            params![order_id, task_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    })?;
    let options: dns::resolver::Options = serde_json::from_str(&options)?;
    options.validate()?;
    let saved: Value = if manual.is_empty() {
        Value::Null
    } else {
        serde_json::from_str(&manual)?
    };
    let resume = saved["order"].as_str();
    let (cert_id, account_id, dns_provider_id, domains_json, challenge_type, email, directory_url, key_pem, account_url, eab_kid, eab_hmac, provider_name) = state.db.with_conn(|c| {
        c.query_row(
            "SELECT o.certificate_id, o.account_id, o.dns_provider_id, o.domains_json, o.challenge_type,
                    a.email, a.directory_url, a.key_pem, a.account_url, a.eab_kid, a.eab_hmac, a.provider
             FROM acme_orders o
             JOIN acme_accounts a ON a.id = o.account_id
             WHERE o.id = ?1",
            [order_id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, String>(9)?,
                    r.get::<_, String>(10)?,
                    r.get::<_, String>(11)?,
                ))
            },
        )
        .map_err(Into::into)
    })?;

    let domains: Vec<String> = serde_json::from_str(&domains_json)?;
    ensure!(!domains.is_empty(), "order has no domains");

    if challenge_type == "http01" {
        stage(state, task_id, "webroot", "HTTP-01");
        crate::sites::apply::http_challenge::verify(state, &domains).await?;
    }
    stage(state, task_id, "account", &provider_name);
    let (dns_provider, dns_creds) = if challenge_type == "dns01" {
        state
            .db
            .with_conn(|c| dns::accounts::load(c, &state.layout, dns_provider_id))?
    } else {
        (String::new(), Value::Null)
    };

    let key = AcmeKey::from_pem(&key_pem)?;
    let mut session = AcmeSession::connect(
        &directory_url,
        key,
        &email,
        &account_url,
        &eab_kid,
        &eab_hmac,
    )
    .await?;

    if account_url.is_empty() && !session.kid.is_empty() {
        state.db.with_conn(|c| {
            c.execute(
                "UPDATE acme_accounts SET account_url = ?2 WHERE id = ?1",
                params![account_id, session.kid],
            )?;
            Ok(())
        })?;
    }

    let identifiers: Vec<Value> = domains
        .iter()
        .map(|d| json!({ "type": "dns", "value": d }))
        .collect();
    let order_resp = if let Some(url) = resume {
        session.signed_post(url, true, None).await?
    } else {
        session
            .signed_post(
                &session.new_order_url.clone(),
                true,
                Some(&json!({ "identifiers": identifiers })),
            )
            .await?
    };
    ensure!(
        order_resp.status == 201 || order_resp.status == 200,
        "ACME newOrder failed ({}): {}",
        order_resp.status,
        response_problem(&order_resp.body)
    );
    let order_url = resume
        .or_else(|| order_resp.header("location"))
        .context("ACME order missing Location")?
        .to_string();
    let order_body: Value = serde_json::from_slice(&order_resp.body)?;
    ensure!(
        matches!(order_body["status"].as_str(), Some("pending" | "ready")),
        "ACME order expired or closed"
    );
    let authz_urls: Vec<String> = order_body["authorizations"]
        .as_array()
        .context("ACME order missing authorizations")?
        .iter()
        .filter_map(|v| v.as_str().map(str::to_string))
        .collect();
    ensure!(
        !authz_urls.is_empty(),
        "ACME order has no authorization URLs"
    );
    let finalize_url = order_body["finalize"]
        .as_str()
        .context("ACME order missing finalize URL")?
        .to_string();

    let mut pending = Vec::new();
    let mut created_http_files = Vec::new();
    let mut created_dns_handles = Vec::new();

    let verify_result: Result<()> = async {
        for authz_url in &authz_urls {
            let az_resp = session.signed_post(authz_url, true, None).await?;
            ensure!(
                az_resp.status == 200,
                "cannot load ACME authorization (HTTP {})",
                az_resp.status
            );
            let az: Value = serde_json::from_slice(&az_resp.body)?;
            let ident_domain = az["identifier"]["value"].as_str().unwrap_or("");
            ensure!(
                domains.iter().any(|name| name
                    .trim_start_matches("*.")
                    .eq_ignore_ascii_case(ident_domain)),
                "authorization is not for a requested domain"
            );
            if az["status"].as_str() == Some("valid") {
                stage(state, task_id, "validated", ident_domain);
                continue;
            }
            let want_type = if challenge_type != "http01" {
                "dns-01"
            } else {
                "http-01"
            };
            let challenge = az["challenges"]
                .as_array()
                .and_then(|arr| arr.iter().find(|c| c["type"].as_str() == Some(want_type)))
                .with_context(|| format!("no {want_type} challenge offered for {ident_domain}"))?;
            let token = challenge["token"]
                .as_str()
                .context("challenge missing token")?;
            ensure!(
                !token.is_empty()
                    && token
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
                "invalid ACME challenge token"
            );
            let challenge_url = challenge["url"].as_str().context("challenge missing url")?;

            stage(
                state,
                task_id,
                "validating",
                &format!("{want_type} · {ident_domain}"),
            );
            if want_type == "http-01" {
                let ka = session.key.key_authorization(token)?;
                created_http_files.push(ChallengeFile::publish(&state.layout, token, &ka)?);
            } else {
                let txt = session.key.dns01_txt_value(token)?;
                let target = options.target(ident_domain).await?;
                if challenge_type == "manual_dns01" {
                    let entry = json!({"name":target,"value":txt});
                    if resume.is_none() {
                        pending.push(entry);
                        continue;
                    }
                    ensure!(
                        saved["records"]
                            .as_array()
                            .is_some_and(|records| records.contains(&entry)),
                        "DNS challenge changed, start a new order"
                    );
                } else {
                    let handle =
                        dns::create_txt_record(&dns_provider, &dns_creds, &target, &txt).await?;
                    created_dns_handles.push(handle);
                    if !options.skip_propagation
                        && let Some(record) = created_dns_handles.last()
                    {
                        dns::wait_for_change(record, &dns_creds).await?;
                    }
                }
                let verification = options.wait(&target, &txt).await;
                if challenge_type == "manual_dns01" {
                    verification.context(PendingTxt)?;
                } else {
                    verification?;
                }
            }

            let trig = session
                .signed_post(challenge_url, true, Some(&json!({})))
                .await?;
            ensure!(
                trig.status < 300,
                "ACME challenge trigger failed ({}): {}",
                trig.status,
                response_problem(&trig.body)
            );

            let mut verified = false;
            for _ in 0..30 {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let poll = session.signed_post(authz_url, true, None).await?;
                ensure!(
                    poll.status == 200,
                    "ACME authorization poll failed (HTTP {})",
                    poll.status
                );
                let body: Value = serde_json::from_slice(&poll.body)?;
                match body["status"].as_str() {
                    Some("valid") => {
                        verified = true;
                        break;
                    }
                    Some("invalid" | "expired" | "revoked" | "deactivated") => {
                        bail!(
                            "ACME challenge rejected for {ident_domain}: {}",
                            problem(&body)
                        );
                    }
                    _ => {}
                }
            }
            ensure!(
                verified,
                "ACME authorization timed out while pending for {ident_domain}"
            );
            stage(state, task_id, "validated", ident_domain);
        }
        Ok(())
    }
    .await;

    drop(created_http_files);
    for h in &created_dns_handles {
        if dns::cleanup_txt_record(h, &dns_creds).await.is_err() {
            // A cleanup warning should not discard a successfully completed authorization.
            stage(
                state,
                task_id,
                "dns_cleanup",
                &format!("{} · {} · #{}", h.provider, h.fqdn, h.record_id),
            );
        }
    }
    verify_result?;
    if !pending.is_empty() {
        let saved = json!({"records":pending,"order":order_url}).to_string();
        state.db.with_conn(|c|{
            ensure!(c.execute("UPDATE acme_orders SET manual_json=?3 WHERE id=?1 AND last_task_id=?2 AND status='issuing'",params![order_id,task_id,saved])?==1,"order changed");
            Ok(())
        })?;
        return Ok(None);
    }

    let mut ready = false;
    for _ in 0..15 {
        let response = session.signed_post(&order_url, true, None).await?;
        ensure!(
            response.status == 200,
            "ACME order poll failed (HTTP {})",
            response.status
        );
        let body: Value = serde_json::from_slice(&response.body)?;
        match body["status"].as_str() {
            Some("ready") => {
                ready = true;
                break;
            }
            Some("pending") => tokio::time::sleep(Duration::from_secs(2)).await,
            _ => bail!("order cannot be finalized: {}", body["status"]),
        }
    }
    ensure!(
        ready,
        "ACME order did not become ready; skipped finalization"
    );

    stage(state, task_id, "finalizing", "");
    // Generate CSR with rcgen
    let mut params_csr = CertificateParams::new(domains.clone())?;
    params_csr.distinguished_name = DistinguishedName::new();
    let leaf_key = tokio::task::spawn_blocking(move || options.key_type.generate()).await??;
    let csr = params_csr.serialize_request(&leaf_key)?;
    let csr_b64 = URL_SAFE_NO_PAD.encode(csr.der());
    let fin_resp = session
        .signed_post(&finalize_url, true, Some(&json!({ "csr": csr_b64 })))
        .await?;
    ensure!(
        fin_resp.status < 300,
        "ACME finalize failed ({}): {}",
        fin_resp.status,
        response_problem(&fin_resp.body)
    );

    let mut cert_url = String::new();
    for _ in 0..20 {
        let poll = session.signed_post(&order_url, true, None).await?;
        let body: Value = serde_json::from_slice(&poll.body)?;
        ensure!(
            poll.status == 200,
            "ACME certificate poll failed (HTTP {})",
            poll.status
        );
        if body["status"] == "valid"
            && let Some(u) = body["certificate"].as_str()
        {
            cert_url = u.to_string();
            break;
        }
        if body["status"].as_str() == Some("invalid") {
            bail!("ACME order finalized as invalid: {}", problem(&body));
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    ensure!(
        !cert_url.is_empty(),
        "ACME server did not produce a certificate URL"
    );

    let cert_resp = session.signed_post(&cert_url, true, None).await?;
    ensure!(
        cert_resp.status == 200,
        "failed to download ACME certificate chain"
    );
    let cert_pem = cert_resp.text().trim().to_string();
    let leaf_key_pem = leaf_key.serialize_pem();
    let fingerprint = crate::tls::check_site_pair(&cert_pem, &leaf_key_pem, &domains)?;
    let leaf = crate::tls::site_certificate(&cert_pem)?;
    let (not_before, not_after) = (leaf.not_before, leaf.not_after);
    let domains_json = serde_json::to_string(&leaf.domains)?;
    let now = Timestamp::now().as_second();
    ensure!(
        (not_before..not_after).contains(&now),
        "issued certificate outside validity period"
    );
    let _site_lock = crate::sites::apply::lock().await;
    // Keep the staging marker even if the order is later deleted. Panel TLS
    // and automatic site selection must never mistake it for a production CA.
    let issuer = if provider_name == "letsencrypt_staging" {
        format!("ACME ({provider_name})")
    } else {
        leaf.issuer
    };
    let name = format!("acme-{}", domains[0].replace('*', "wildcard"));
    let final_cert_id = state.db.with_conn(|conn| {
        let c = conn.unchecked_transaction()?;
        let final_cert_id = if cert_id > 0 {
            let rows = c.execute(
                "UPDATE certificates SET domains_json=?2, issuer=?3, fingerprint=?4,
                 not_before=?5, not_after=?6, cert_pem=?7, key_pem=?8 WHERE id=?1 AND source='acme'",
                params![cert_id, domains_json, issuer, fingerprint, not_before, not_after, cert_pem, leaf_key_pem],
            )?;
            ensure!(rows == 1, "ACME certificate was removed during renewal");
            cert_id
        } else {
            c.execute(
                "INSERT INTO certificates (name, source, domains_json, issuer, fingerprint, not_before, not_after, cert_pem, key_pem, bound_panel, created_at)
                 VALUES (?1, 'acme', ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9)",
                params![name, domains_json, issuer, fingerprint, not_before, not_after, cert_pem, leaf_key_pem, now],
            )?;
            c.last_insert_rowid()
        };
        let changed = c.execute(
            "UPDATE acme_orders SET certificate_id=?2, manual_json='', status='deploying', last_error='', last_attempt_at=?3, updated_at=?3 WHERE id=?1 AND status='issuing'",
            params![order_id, final_cert_id, now],
        )?;
        ensure!(changed == 1, "ACME order removed during issuance");
        c.commit()?;
        Ok(final_cert_id)
    })?;

    Ok(Some(final_cert_id))
}
