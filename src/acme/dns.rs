//! ACME DNS-01 TXT record automation for Cloudflare, Aliyun DNS, and Tencent Cloud DNSPod.

use crate::net_http::{self, HttpRequest};
use anyhow::{Context, Result, bail, ensure};
use base64::Engine;
use hmac::{Hmac, KeyInit, Mac};
use jiff::Timestamp;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone)]
pub struct DnsRecordHandle {
    pub provider: String,
    pub zone_id: String,
    pub record_id: String,
    pub fqdn: String,
}

#[cfg(test)]
const MULTIPART_PUBLIC_SUFFIXES: &[&str] = &[
    "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn", "co.uk", "org.uk", "gov.uk",
    "ac.uk", "me.uk", "com.au", "net.au", "org.au", "edu.au", "co.jp", "ne.jp", "or.jp", "ac.jp",
    "com.tw", "org.tw", "net.tw", "idv.tw", "com.hk", "org.hk", "net.hk", "com.sg", "org.sg",
    "com.my", "com.br", "com.mx", "com.tr", "co.kr", "co.nz", "co.in", "co.za", "co.id",
];

/// Derives `(apex_zone, relative_rr, fqdn)` for `_acme-challenge.<domain>`.
/// Strips leading `*.` for wildcard domains and handles multi-part public suffixes
/// such as `.com.cn`, `.co.uk`, `.co.jp`, `.com.tw`, `.com.hk`, `.com.au`.
#[cfg(test)]
pub fn split_acme_dns_name(domain: &str) -> (String, String, String) {
    let clean = domain
        .trim()
        .trim_start_matches("*.")
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let fqdn = format!("_acme-challenge.{clean}");
    let labels: Vec<&str> = clean.split('.').collect();
    let apex_len = if labels.len() >= 3 {
        let last_two = format!("{}.{}", labels[labels.len() - 2], labels[labels.len() - 1]);
        if MULTIPART_PUBLIC_SUFFIXES.contains(&last_two.as_str()) {
            3
        } else {
            2
        }
    } else {
        labels.len()
    };
    if labels.len() <= apex_len {
        (clean, "_acme-challenge".to_string(), fqdn)
    } else {
        let apex = labels[labels.len() - apex_len..].join(".");
        let sub = labels[..labels.len() - apex_len].join(".");
        (apex, format!("_acme-challenge.{sub}"), fqdn)
    }
}

fn percent_encode_rfc3986(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// Computes Aliyun DNS RPC Signature (HMAC-SHA1 over canonicalized query string).
pub fn sign_aliyun_rpc(params: &BTreeMap<String, String>, access_secret: &str) -> String {
    let canonical: String = params
        .iter()
        .map(|(k, v)| {
            format!(
                "{}={}",
                percent_encode_rfc3986(k),
                percent_encode_rfc3986(v)
            )
        })
        .collect::<Vec<_>>()
        .join("&");
    let string_to_sign = format!("GET&%2F&{}", percent_encode_rfc3986(&canonical));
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
        let resp = net_http::send(&req).await?;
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
        .map(|(k, v)| {
            format!(
                "{}={}",
                percent_encode_rfc3986(k),
                percent_encode_rfc3986(v)
            )
        })
        .collect::<Vec<_>>()
        .join("&");
    let response = net_http::send(&HttpRequest::new(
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
    let response = net_http::send(&req).await?;
    let data: Value = serde_json::from_slice(&response.body)?;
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
    match provider {
        "cloudflare" => {
            let token = creds["api_token"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .context("Cloudflare api_token required")?;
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
            let resp = net_http::send(&req).await?;
            let json: Value = serde_json::from_slice(&resp.body)?;
            ensure!(
                resp.status < 300 && json["success"].as_bool() == Some(true),
                "Cloudflare TXT create failed: {}",
                resp.text()
            );
            let record_id = json["result"]["id"]
                .as_str()
                .filter(|s| !s.is_empty())
                .context("missing Cloudflare record ID")?
                .to_string();
            Ok(DnsRecordHandle {
                provider: "cloudflare".into(),
                zone_id,
                record_id,
                fqdn,
            })
        }
        "aliyun" => {
            let key_id = creds["access_key_id"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .context("Aliyun access_key_id required")?;
            let secret = creds["access_key_secret"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .context("Aliyun access_key_secret required")?;
            let apex = find_aliyun_zone(key_id, secret, &domain).await?;
            let rr = fqdn
                .strip_suffix(&format!(".{apex}"))
                .context("DNS zone mismatch")?;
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
                zone_id: apex,
                record_id,
                fqdn,
            })
        }
        "dnspod" => {
            let sid = creds["secret_id"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .context("DNSPod secret_id required")?;
            let skey = creds["secret_key"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .context("DNSPod secret_key required")?;
            let apex = find_dnspod_zone(sid, skey, &domain).await?;
            let rr = fqdn
                .strip_suffix(&format!(".{apex}"))
                .context("DNS zone mismatch")?;
            let json=dnspod_rpc(sid,skey,"CreateRecord",json!({"Domain":apex,"SubDomain":rr,"RecordType":"TXT","RecordLine":"默认","Value":txt_value,"TTL":600})).await?;
            let record_id = json["Response"]["RecordId"]
                .as_u64()
                .context("missing DNSPod record ID")?
                .to_string();
            Ok(DnsRecordHandle {
                provider: "dnspod".into(),
                zone_id: apex,
                record_id,
                fqdn,
            })
        }
        other => bail!("unsupported DNS provider: {other}"),
    }
}

pub async fn cleanup_txt_record(handle: &DnsRecordHandle, creds: &Value) {
    if handle.record_id.is_empty() {
        return;
    }
    tracing::debug!(provider = %handle.provider, fqdn = %handle.fqdn, "cleaning up ACME TXT record");
    match handle.provider.as_str() {
        "cloudflare" => {
            if let Some(token) = creds["api_token"].as_str() {
                let req = HttpRequest::new(
                    "DELETE",
                    format!(
                        "https://api.cloudflare.com/client/v4/zones/{}/dns_records/{}",
                        handle.zone_id, handle.record_id
                    ),
                )
                .header("Authorization", format!("Bearer {}", token.trim()));
                let _ = net_http::send(&req).await;
            }
        }
        "aliyun" => {
            if let (Some(kid), Some(sec)) = (
                creds["access_key_id"].as_str(),
                creds["access_key_secret"].as_str(),
            ) {
                let mut params = BTreeMap::new();
                params.insert("Action".into(), "DeleteDomainRecord".into());
                params.insert("RecordId".into(), handle.record_id.clone());
                params.insert("Format".into(), "JSON".into());
                params.insert("Version".into(), "2015-01-09".into());
                params.insert("AccessKeyId".into(), kid.trim().to_string());
                params.insert("SignatureMethod".into(), "HMAC-SHA1".into());
                params.insert("SignatureVersion".into(), "1.0".into());
                params.insert("SignatureNonce".into(), uuid::Uuid::new_v4().to_string());
                params.insert(
                    "Timestamp".into(),
                    Timestamp::now().strftime("%Y-%m-%dT%H:%M:%SZ").to_string(),
                );
                let sig = sign_aliyun_rpc(&params, sec.trim());
                params.insert("Signature".into(), sig);
                let qs: String = params
                    .iter()
                    .map(|(k, v)| {
                        format!(
                            "{}={}",
                            percent_encode_rfc3986(k),
                            percent_encode_rfc3986(v)
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("&");
                let _ = net_http::send(&HttpRequest::new(
                    "GET",
                    format!("https://alidns.aliyuncs.com/?{qs}"),
                ))
                .await;
            }
        }
        "dnspod" => {
            if let (Some(sid), Some(skey), Ok(rid)) = (
                creds["secret_id"].as_str(),
                creds["secret_key"].as_str(),
                handle.record_id.parse::<u64>(),
            ) {
                let payload = json!({ "Domain": handle.zone_id, "RecordId": rid }).to_string();
                let now = Timestamp::now();
                let ts = now.as_second();
                let date = now.strftime("%Y-%m-%d").to_string();
                if let Ok(auth) = sign_tencent_tc3(
                    sid.trim(),
                    skey.trim(),
                    "dnspod",
                    "dnspod.tencentcloudapi.com",
                    &payload,
                    ts,
                    &date,
                ) {
                    let req = HttpRequest::new("POST", "https://dnspod.tencentcloudapi.com/")
                        .header("Content-Type", "application/json; charset=utf-8")
                        .header("Authorization", auth)
                        .header("X-TC-Action", "DeleteRecord")
                        .header("X-TC-Version", "2021-03-23")
                        .header("X-TC-Timestamp", ts.to_string())
                        .body(payload.into_bytes());
                    let _ = net_http::send(&req).await;
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_apex_and_wildcard_acme_dns_names_and_signs_requests() {
        assert_eq!(
            split_acme_dns_name("example.com"),
            (
                "example.com".into(),
                "_acme-challenge".into(),
                "_acme-challenge.example.com".into()
            )
        );
        assert_eq!(
            split_acme_dns_name("*.api.example.com"),
            (
                "example.com".into(),
                "_acme-challenge.api".into(),
                "_acme-challenge.api.example.com".into()
            )
        );
        assert_eq!(
            split_acme_dns_name("*.api.example.co.uk"),
            (
                "example.co.uk".into(),
                "_acme-challenge.api".into(),
                "_acme-challenge.api.example.co.uk".into()
            )
        );
        assert_eq!(
            split_acme_dns_name("blog.corp.com.cn"),
            (
                "corp.com.cn".into(),
                "_acme-challenge.blog".into(),
                "_acme-challenge.blog.corp.com.cn".into()
            )
        );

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
