//! ACME DNS-01 automation. Some providers assign record IDs, others own a
//! single set of TXT values per name and require a read before each change.

pub(crate) mod accounts;
mod external;
mod godaddy;
mod huaweicloud;
pub(crate) mod records;
pub(crate) mod resolver;
mod route53;

use crate::http_client::{self, HttpRequest};
use crate::ops::uri::component as encode;
use anyhow::{Context, Result, bail, ensure};
use base64::Engine;
use hmac::{Hmac, KeyInit, Mac};
use jiff::Timestamp;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

type HmacSha256 = Hmac<Sha256>;

pub struct DnsRecordHandle {
    pub provider: String,
    pub zone_id: String,
    pub record_id: String,
    pub fqdn: String,
    // Kept only in memory. Never include a challenge value in task output.
    txt: String,
}

fn challenge_name(domain: &str) -> Result<(String, String)> {
    let domain = domain
        .trim()
        .trim_start_matches("*.")
        .trim_end_matches('.')
        .to_ascii_lowercase();
    ensure!(
        domain.len() <= 253
            && domain.split('.').all(|part| (1..=63).contains(&part.len())
                && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')),
        "invalid DNS identifier"
    );
    let fqdn = format!("_acme-challenge.{domain}");
    Ok((domain, fqdn))
}

// The provider confirms the actual managed zone, which may be a delegated subdomain.
fn relative_record<'a>(fqdn: &'a str, zone: &str) -> Result<&'a str> {
    fqdn.strip_suffix(&format!(".{zone}"))
        .context("DNS zone mismatch")
}

fn credential<'a>(creds: &'a Value, key: &str) -> Result<&'a str> {
    creds[key]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .with_context(|| format!("DNS credential {key} required"))
}

/// Computes Aliyun DNS RPC Signature (HMAC-SHA1 over canonicalized query string).
pub fn sign_aliyun_rpc(params: &BTreeMap<String, String>, access_secret: &str) -> String {
    let canonical: String = params
        .iter()
        .map(|(k, v)| format!("{}={}", encode(k), encode(v)))
        .collect::<Vec<_>>()
        .join("&");
    let string_to_sign = format!("GET&%2F&{}", encode(&canonical));
    let key = ring::hmac::Key::new(
        ring::hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY,
        format!("{access_secret}&").as_bytes(),
    );
    let tag = ring::hmac::sign(&key, string_to_sign.as_bytes());
    base64::engine::general_purpose::STANDARD.encode(tag.as_ref())
}

/// Computes Tencent Cloud v3 TC3-HMAC-SHA256 Authorization header for DNSPod API.
pub fn sign_tencent_tc3(
    secret_id: &str,
    secret_key: &str,
    service: &str,
    host: &str,
    payload: &str,
    timestamp: i64,
    date_utc: &str,
) -> Result<String> {
    let hashed_payload = hex::encode(Sha256::digest(payload.as_bytes()));
    let canonical_headers = format!("content-type:application/json; charset=utf-8\nhost:{host}\n");
    let signed_headers = "content-type;host";
    let canonical_request =
        format!("POST\n/\n\n{canonical_headers}\n{signed_headers}\n{hashed_payload}");
    let hashed_canonical = hex::encode(Sha256::digest(canonical_request.as_bytes()));
    let credential_scope = format!("{date_utc}/{service}/tc3_request");
    let string_to_sign =
        format!("TC3-HMAC-SHA256\n{timestamp}\n{credential_scope}\n{hashed_canonical}");

    let mut mac_date = HmacSha256::new_from_slice(format!("TC3{secret_key}").as_bytes())?;
    mac_date.update(date_utc.as_bytes());
    let secret_date = mac_date.finalize().into_bytes();

    let mut mac_svc = HmacSha256::new_from_slice(&secret_date)?;
    mac_svc.update(service.as_bytes());
    let secret_service = mac_svc.finalize().into_bytes();

    let mut mac_sign = HmacSha256::new_from_slice(&secret_service)?;
    mac_sign.update(b"tc3_request");
    let secret_signing = mac_sign.finalize().into_bytes();

    let mut mac_final = HmacSha256::new_from_slice(&secret_signing)?;
    mac_final.update(string_to_sign.as_bytes());
    let signature = hex::encode(mac_final.finalize().into_bytes());

    Ok(format!(
        "TC3-HMAC-SHA256 Credential={secret_id}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}"
    ))
}

// Consider each parent from the most specific zone down. Delegations can
// occur at any depth, independently of the public suffix of the hostname.
fn candidates(domain: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(Some(domain), |name| name.split_once('.').map(|(_, p)| p))
        .take_while(|name| name.contains('.'))
}

async fn find_cloudflare_zone(token: &str, domain: &str) -> Result<String> {
    for name in candidates(domain) {
        let req = HttpRequest::new(
            "GET",
            format!("https://api.cloudflare.com/client/v4/zones?name={name}"),
        )
        .header("Authorization", format!("Bearer {token}"));
        let resp = http_client::send(&req).await?;
        let data: Value = serde_json::from_slice(&resp.body)?;
        ensure!(
            resp.status == 200 && data["success"] == true,
            "cannot list Cloudflare zones"
        );
        let rows = data["result"]
            .as_array()
            .context("invalid Cloudflare zone response")?;
        if let Some(id) = rows
            .iter()
            .find(|v| {
                v["name"]
                    .as_str()
                    .is_some_and(|n| n.eq_ignore_ascii_case(name))
            })
            .and_then(|v| v["id"].as_str())
        {
            return Ok(id.to_owned());
        }
    }
    bail!("no Cloudflare zone found for {domain}")
}

async fn aliyun_rpc(
    kid: &str,
    secret: &str,
    action: &str,
    values: &[(&str, &str)],
) -> Result<Value> {
    let mut params: BTreeMap<String, String> = values
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    for (key, value) in [
        ("Action", action),
        ("Format", "JSON"),
        ("Version", "2015-01-09"),
        ("AccessKeyId", kid),
        ("SignatureMethod", "HMAC-SHA1"),
        ("SignatureVersion", "1.0"),
    ] {
        params.insert(key.into(), value.into());
    }
    params.insert("SignatureNonce".into(), uuid::Uuid::new_v4().to_string());
    params.insert(
        "Timestamp".into(),
        Timestamp::now().strftime("%Y-%m-%dT%H:%M:%SZ").to_string(),
    );
    let signature = sign_aliyun_rpc(&params, secret);
    params.insert("Signature".into(), signature);
    let query = params
        .iter()
        .map(|(k, v)| format!("{}={}", encode(k), encode(v)))
        .collect::<Vec<_>>()
        .join("&");
    let response = http_client::send(&HttpRequest::new(
        "GET",
        format!("https://alidns.aliyuncs.com/?{query}"),
    ))
    .await?;
    let data: Value = serde_json::from_slice(&response.body)?;
    ensure!(
        response.status == 200 && data["Code"].is_null(),
        "Aliyun {action} failed: {}",
        data["Code"]
    );
    Ok(data)
}

async fn find_aliyun_zone(kid: &str, secret: &str, domain: &str) -> Result<String> {
    for zone in candidates(domain) {
        let data = aliyun_rpc(
            kid,
            secret,
            "DescribeDomains",
            &[("KeyWord", zone), ("SearchMode", "EXACT")],
        )
        .await?;
        if data["Domains"]["Domain"].as_array().is_some_and(|rows| {
            rows.iter().any(|v| {
                v["DomainName"]
                    .as_str()
                    .is_some_and(|name| name.eq_ignore_ascii_case(zone))
            })
        }) {
            return Ok(zone.into());
        }
    }
    bail!("no Aliyun DNS zone found for {domain}")
}

async fn dnspod_rpc(sid: &str, key: &str, action: &str, body: Value) -> Result<Value> {
    let payload = serde_json::to_string(&body)?;
    let now = Timestamp::now();
    let ts = now.as_second();
    let date = now.strftime("%Y-%m-%d").to_string();
    let auth = sign_tencent_tc3(
        sid,
        key,
        "dnspod",
        "dnspod.tencentcloudapi.com",
        &payload,
        ts,
        &date,
    )?;
    let req = HttpRequest::new("POST", "https://dnspod.tencentcloudapi.com/")
        .header("Content-Type", "application/json; charset=utf-8")
        .header("Authorization", auth)
        .header("X-TC-Action", action)
        .header("X-TC-Version", "2021-03-23")
        .header("X-TC-Timestamp", ts.to_string())
        .body(payload.into_bytes());
    let response = http_client::send(&req).await?;
    let data: Value = serde_json::from_slice(&response.body)?;
    if response.status == 200
        && action == "DescribeRecordList"
        && data["Response"]["Error"]["Code"] == "ResourceNotFound.NoDataOfRecord"
    {
        return Ok(json!({"Response":{"RecordList":[]}}));
    }
    ensure!(
        response.status == 200 && data["Response"]["Error"].is_null(),
        "DNSPod {action} failed: {}",
        data["Response"]["Error"]["Code"]
    );
    Ok(data)
}

async fn find_dnspod_zone(sid: &str, key: &str, domain: &str) -> Result<String> {
    let mut offset = 0;
    let mut best = String::new();
    loop {
        let data = dnspod_rpc(
            sid,
            key,
            "DescribeDomainList",
            json!({"Offset":offset,"Limit":100}),
        )
        .await?;
        let rows = data["Response"]["DomainList"]
            .as_array()
            .context("cannot list DNSPod zones")?;
        for name in rows.iter().filter_map(|v| v["Name"].as_str()) {
            if name.len() > best.len()
                && candidates(domain).any(|candidate| name.eq_ignore_ascii_case(candidate))
            {
                best = name.to_ascii_lowercase();
            }
        }
        offset += rows.len();
        if best == domain || rows.len() < 100 {
            break;
        }
        ensure!(offset < 100000, "DNSPod zone list too large");
    }
    ensure!(!best.is_empty(), "no DNSPod zone found for {domain}");
    Ok(best)
}

pub async fn create_txt_record(
    provider: &str,
    creds: &Value,
    domain: &str,
    txt_value: &str,
) -> Result<DnsRecordHandle> {
    ensure!(resolver::valid_name(domain), "invalid challenge name");
    let fqdn = domain.to_owned();
    let domain = fqdn
        .split_once('.')
        .context("missing DNS zone")?
        .1
        .to_owned();
    ensure!(
        !txt_value.is_empty()
            && txt_value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
        "invalid DNS-01 challenge value"
    );
    match provider {
        name if external::PROVIDERS.contains(&name) => {
            external::create(provider, creds, &fqdn, txt_value).await
        }
        "huaweicloud" | "route53" | "godaddy" => {
            let (zone_id, record_id) = match provider {
                "huaweicloud" => huaweicloud::create(creds, &domain, &fqdn, txt_value).await?,
                "route53" => route53::create(creds, &domain, &fqdn, txt_value).await?,
                _ => godaddy::create(creds, &domain, &fqdn, txt_value).await?,
            };
            Ok(DnsRecordHandle {
                provider: provider.into(),
                zone_id,
                record_id,
                fqdn,
                txt: txt_value.into(),
            })
        }
        "cloudflare" => {
            let token = credential(creds, "api_token")?;
            let zone_id = if let Some(z) = creds["zone_id"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                z.to_string()
            } else {
                find_cloudflare_zone(token, &domain).await?
            };
            ensure!(
                !zone_id.is_empty() && zone_id.bytes().all(|b| b.is_ascii_alphanumeric()),
                "invalid Cloudflare zone ID"
            );
            let body = serde_json::to_vec(&json!({
                "type": "TXT",
                "name": fqdn,
                "content": txt_value,
                "ttl": 120
            }))?;
            let req = HttpRequest::new(
                "POST",
                format!("https://api.cloudflare.com/client/v4/zones/{zone_id}/dns_records"),
            )
            .header("Authorization", format!("Bearer {token}"))
            .header("Content-Type", "application/json")
            .body(body);
            let resp = http_client::send(&req).await?;
            let json: Value = serde_json::from_slice(&resp.body)?;
            ensure!(
                resp.status < 300 && json["success"].as_bool() == Some(true),
                "Cloudflare TXT create failed (HTTP {}, code {})",
                resp.status,
                json["errors"][0]["code"].as_i64().unwrap_or_default()
            );
            let record_id = json["result"]["id"]
                .as_str()
                .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric()))
                .context("missing Cloudflare record ID")?
                .to_string();
            Ok(DnsRecordHandle {
                provider: "cloudflare".into(),
                txt: String::new(),
                zone_id,
                record_id,
                fqdn,
            })
        }
        "aliyun" => {
            let key_id = credential(creds, "access_key_id")?;
            let secret = credential(creds, "access_key_secret")?;
            let apex = find_aliyun_zone(key_id, secret, &domain).await?;
            let rr = relative_record(&fqdn, &apex)?;
            let json = aliyun_rpc(
                key_id,
                secret,
                "AddDomainRecord",
                &[
                    ("DomainName", &apex),
                    ("RR", rr),
                    ("Type", "TXT"),
                    ("Value", txt_value),
                    ("TTL", "600"),
                ],
            )
            .await?;
            let record_id = json["RecordId"]
                .as_str()
                .filter(|v| !v.is_empty())
                .context("missing Aliyun record ID")?
                .to_owned();
            Ok(DnsRecordHandle {
                provider: "aliyun".into(),
                txt: String::new(),
                zone_id: apex,
                record_id,
                fqdn,
            })
        }
        "dnspod" => {
            let sid = credential(creds, "secret_id")?;
            let skey = credential(creds, "secret_key")?;
            let apex = find_dnspod_zone(sid, skey, &domain).await?;
            let rr = relative_record(&fqdn, &apex)?;
            let json=dnspod_rpc(sid,skey,"CreateRecord",json!({"Domain":apex,"SubDomain":rr,"RecordType":"TXT","RecordLine":"默认","Value":txt_value,"TTL":600})).await?;
            let record_id = json["Response"]["RecordId"]
                .as_u64()
                .context("missing DNSPod record ID")?
                .to_string();
            Ok(DnsRecordHandle {
                provider: "dnspod".into(),
                txt: String::new(),
                zone_id: apex,
                record_id,
                fqdn,
            })
        }
        other => bail!("unsupported DNS provider: {other}"),
    }
}

// Register the cleanup handle before polling so even a failed propagation
// check is followed by cleanup.
pub(super) async fn wait_for_change(handle: &DnsRecordHandle, creds: &Value) -> Result<()> {
    if handle.provider == "route53" {
        return route53::wait(creds, &handle.record_id).await;
    }
    Ok(())
}

/// Delete only the specific TXT record created by this challenge. Other orders
/// and wildcard validations can share its owner name.
pub async fn cleanup_txt_record(handle: &DnsRecordHandle, creds: &Value) -> Result<()> {
    match handle.provider.as_str() {
        name if external::PROVIDERS.contains(&name) => external::cleanup(handle, creds).await?,
        "huaweicloud" => huaweicloud::cleanup(creds, handle).await?,
        "route53" => route53::cleanup(creds, handle).await?,
        "godaddy" => godaddy::cleanup(creds, handle).await?,
        "cloudflare" => {
            let token = credential(creds, "api_token")?;
            let req = HttpRequest::new(
                "DELETE",
                format!(
                    "https://api.cloudflare.com/client/v4/zones/{}/dns_records/{}",
                    handle.zone_id, handle.record_id
                ),
            )
            .header("Authorization", format!("Bearer {token}"));
            let resp = http_client::send(&req).await?;
            let data: Value = serde_json::from_slice(&resp.body)?;
            ensure!(
                resp.status < 300 && data["success"] == true,
                "Cloudflare TXT deletion failed"
            );
        }
        "aliyun" => {
            aliyun_rpc(
                credential(creds, "access_key_id")?,
                credential(creds, "access_key_secret")?,
                "DeleteDomainRecord",
                &[("RecordId", &handle.record_id)],
            )
            .await?;
        }
        "dnspod" => {
            let record_id = handle.record_id.parse::<u64>()?;
            dnspod_rpc(
                credential(creds, "secret_id")?,
                credential(creds, "secret_key")?,
                "DeleteRecord",
                json!({"Domain":handle.zone_id,"RecordId":record_id}),
            )
            .await?;
        }
        other => bail!("unsupported DNS provider: {other}"),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_apex_and_wildcard_acme_dns_names_and_signs_requests() {
        for (domain, zone, rr, expected) in [
            (
                "example.com",
                "example.com",
                "_acme-challenge",
                "_acme-challenge.example.com",
            ),
            (
                "*.api.example.com",
                "example.com",
                "_acme-challenge.api",
                "_acme-challenge.api.example.com",
            ),
            (
                "*.api.example.co.uk",
                "example.co.uk",
                "_acme-challenge.api",
                "_acme-challenge.api.example.co.uk",
            ),
            (
                "blog.corp.com.cn",
                "corp.com.cn",
                "_acme-challenge.blog",
                "_acme-challenge.blog.corp.com.cn",
            ),
        ] {
            let (clean, fqdn) = challenge_name(domain).unwrap();
            assert!(candidates(&clean).any(|candidate| candidate == zone));
            assert_eq!(relative_record(&fqdn, zone).unwrap(), rr);
            assert_eq!(fqdn, expected);
        }

        let mut p = BTreeMap::new();
        p.insert("Action".into(), "AddDomainRecord".into());
        p.insert("DomainName".into(), "example.com".into());
        assert!(!sign_aliyun_rpc(&p, "test-secret").is_empty());

        let tc3 = sign_tencent_tc3(
            "AKIDtest",
            "SecretTest",
            "dnspod",
            "dnspod.tencentcloudapi.com",
            "{}",
            1700000000,
            "2023-11-14",
        )
        .unwrap();
        assert!(
            tc3.starts_with("TC3-HMAC-SHA256 Credential=AKIDtest/2023-11-14/dnspod/tc3_request")
        );
    }
}
