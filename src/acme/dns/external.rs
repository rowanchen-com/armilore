//! DNS-01 adapters with an explicitly configured zone. Neither remote error
//! bodies nor URLs containing credentials may reach the task log.
mod namecheap;
mod signed;

use super::{DnsRecordHandle, credential, relative_record};
use crate::http_client::{self, HttpRequest};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

pub(super) const PROVIDERS: &[&str] = &[
    "namecheap",
    "porkbun",
    "clouddns",
    "baidu",
    "volcengine",
    "powerdns",
    "westcn",
    "webhook",
];

fn segment(s: &str) -> Result<&str> {
    ensure!(
        (1..=128).contains(&s.len())
            && !matches!(s, "." | "..")
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.')),
        "invalid DNS API identifier"
    );
    Ok(s)
}
fn id(v: &Value) -> Result<String> {
    if let Some(n) = v.as_u64() {
        return Ok(n.to_string());
    }
    Ok(segment(v.as_str().context("missing DNS API identifier")?)?.to_owned())
}
fn zone(c: &Value) -> Result<String> {
    let s = crate::sites::nginx::normalize_domain(credential(c, "zone")?)?;
    ensure!(s.contains('.'), "zone must be a domain name");
    Ok(s)
}
pub(super) fn validate(provider: &str, c: &Value) -> Result<()> {
    zone(c)?;
    if matches!(provider, "webhook" | "powerdns") {
        let url = http_client::public_endpoint(credential(c, "endpoint")?)?;
        ensure!(
            url.scheme() == "https" && url.query().is_none(),
            "public HTTPS endpoint required"
        );
    }
    match provider {
        "powerdns" => {
            segment(credential(c, "server_id")?)?;
        }
        "namecheap" => ensure!(
            credential(c, "client_ip")?
                .parse::<std::net::Ipv4Addr>()
                .is_ok(),
            "IPv4 address required"
        ),
        "volcengine" => ensure!(
            credential(c, "zid")?.parse::<u64>().is_ok_and(|n| n > 0),
            "invalid zone ID"
        ),
        _ => {}
    }
    Ok(())
}

pub(super) async fn create(
    provider: &str,
    creds: &Value,
    fqdn: &str,
    txt: &str,
) -> Result<DnsRecordHandle> {
    let mut handle = DnsRecordHandle {
        provider: provider.into(),
        zone_id: zone(creds)?,
        record_id: String::new(),
        fqdn: fqdn.into(),
        txt: txt.into(),
    };
    handle.record_id = change(&handle, creds, false).await?;
    Ok(handle)
}
pub(super) async fn cleanup(h: &DnsRecordHandle, c: &Value) -> Result<()> {
    change(h, c, true).await?;
    Ok(())
}
async fn change(h: &DnsRecordHandle, c: &Value, remove: bool) -> Result<String> {
    validate(&h.provider, c)?;
    ensure!(h.zone_id == zone(c)?, "DNS zone changed");
    let host = relative_record(&h.fqdn, &h.zone_id)?;
    match h.provider.as_str() {
        "namecheap" => namecheap::change(h, c, host, remove).await,
        "westcn" => signed::west(h, c, host, remove).await,
        "volcengine" => signed::volc(h, c, host, remove).await,
        "baidu" => signed::baidu(h, c, host, remove).await,
        "powerdns" => powerdns(h, c, remove).await,
        "clouddns" => cloud_dns(h, c, remove).await,
        "porkbun" => {
            let mut payload = json!({"apikey":credential(c,"api_key")?,"secretapikey":credential(c,"secret_api_key")?});
            let path = if remove {
                format!("delete/{}/{}", h.zone_id, segment(&h.record_id)?)
            } else {
                payload["name"] = json!(host);
                payload["type"] = json!("TXT");
                payload["content"] = json!(h.txt);
                payload["ttl"] = json!("600");
                format!("create/{}", h.zone_id)
            };
            let v = send(body(
                HttpRequest::new(
                    "POST",
                    format!("https://api.porkbun.com/api/json/v3/dns/{path}"),
                ),
                payload,
            ))
            .await?;
            ensure!(v["status"] == "SUCCESS", "Porkbun record change failed");
            if remove {
                Ok(String::new())
            } else {
                id(&v["id"])
            }
        }
        "webhook" => {
            let req = HttpRequest::new("POST", credential(c, "endpoint")?).header(
                "Authorization",
                format!("Bearer {}", credential(c, "api_token")?),
            );
            let out = send(body(req, json!({"action":if remove{"cleanup"}else{"present"},"zone":h.zone_id,"fqdn":h.fqdn,"value":h.txt,"ttl":600,"record_id":h.record_id}))).await?;
            ensure!(out["success"] != false, "DNS webhook rejected operation");
            if out["id"].is_null() {
                Ok(String::new())
            } else {
                id(&out["id"])
            }
        }
        _ => bail!("unsupported DNS provider"),
    }
}
fn body(req: HttpRequest, payload: Value) -> HttpRequest {
    req.header("Content-Type", "application/json")
        .body(payload.to_string())
}
async fn bytes(mut req: HttpRequest) -> Result<Vec<u8>> {
    req.block_private_ips = true;
    req.timeout_secs = 20;
    req.max_response_bytes = 4 * 1024 * 1024;
    let r = http_client::send(&req)
        .await
        .map_err(|_| anyhow::anyhow!("DNS provider request failed"))?;
    ensure!(
        (200..300).contains(&r.status),
        "DNS provider returned HTTP {}",
        r.status
    );
    Ok(r.body)
}
async fn send(req: HttpRequest) -> Result<Value> {
    let data = bytes(req).await?;
    if data.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&data).map_err(|_| anyhow::anyhow!("invalid DNS API response"))
}
fn form(req: HttpRequest, fields: Vec<(&str, &str)>) -> HttpRequest {
    req.header("Content-Type", "application/x-www-form-urlencoded")
        .body(
            url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs(fields)
                .finish(),
        )
}

async fn powerdns(h: &DnsRecordHandle, c: &Value, remove: bool) -> Result<String> {
    let url = format!(
        "{}/api/v1/servers/{}/zones/{}.",
        credential(c, "endpoint")?.trim_end_matches('/'),
        credential(c, "server_id")?,
        h.zone_id
    );
    let key = credential(c, "api_key")?;
    let request = |method: &str| HttpRequest::new(method, &url).header("X-API-Key", key);
    let result = send(request("GET")).await?;
    let name = format!("{}.", h.fqdn);
    let sets = result["rrsets"]
        .as_array()
        .context("missing DNS record sets")?;
    let existing = sets.iter().find(|r| {
        r["type"] == "TXT"
            && r["name"]
                .as_str()
                .is_some_and(|s| s.eq_ignore_ascii_case(&name))
    });
    let (ttl, mut records) = if let Some(set) = existing {
        (
            set["ttl"].as_u64().context("invalid DNS TTL")?,
            set["records"]
                .as_array()
                .context("invalid TXT record set")?
                .clone(),
        )
    } else {
        (600, vec![])
    };
    let text = format!("\"{}\"", h.txt);
    let idx = records.iter().position(|v| v["content"] == text);
    if remove {
        let Some(idx) = idx else {
            return Ok(String::new());
        };
        records.remove(idx);
    } else {
        ensure!(idx.is_none(), "challenge already exists");
        records.push(json!({"content":text,"disabled":false}));
    }
    let mut rr = json!({"name":name,"type":"TXT","changetype":"DELETE"});
    if !records.is_empty() {
        rr["changetype"] = json!("REPLACE");
        rr["ttl"] = json!(ttl);
        rr["records"] = json!(records);
    }
    send(body(request("PATCH"), json!({"rrsets":[rr]}))).await?;
    Ok(String::new())
}

async fn cloud_dns(h: &DnsRecordHandle, c: &Value, remove: bool) -> Result<String> {
    let auth = send(body(
        HttpRequest::new(
            "POST",
            "https://admin.vshosting.cloud/api/public/auth/login",
        ),
        json!({"email":credential(c,"email")?,"password":credential(c,"password")?}),
    ))
    .await?;
    let token = credential(&auth, "accessToken")?;
    ensure!(
        token.bytes().all(|b| b.is_ascii_graphic()),
        "invalid CloudDNS response"
    );
    let request = |method: &str, path: &str| {
        HttpRequest::new(
            method,
            format!("https://admin.vshosting.cloud/clouddns/{path}"),
        )
        .header("Authorization", format!("Bearer {token}"))
    };
    let domains = send(body(request("POST", "domain/search"), json!({"search":[{"name":"clientId","operator":"eq","value":credential(c,"client_id")?}],"limit":10000}))).await?;
    let item = domains["items"]
        .as_array()
        .context("invalid CloudDNS response")?
        .iter()
        .find(|v| {
            v["domainName"]
                .as_str()
                .is_some_and(|n| n.trim_end_matches('.').eq_ignore_ascii_case(&h.zone_id))
        })
        .context("CloudDNS zone not found")?;
    let zid = id(&item["id"])?;
    let domain = send(request("GET", &format!("domain/{zid}"))).await?;
    let active = &domain["activeDomainRecordList"];
    let draft = &domain["lastDomainRecordList"];
    ensure!(
        !active.is_null() && active == draft,
        "CloudDNS has unpublished changes"
    );
    let record = if remove {
        send(request(
            "DELETE",
            &format!("record/{}", segment(&h.record_id)?),
        ))
        .await?;
        String::new()
    } else {
        let v = send(body(request("POST", "record-txt"), json!({"name":format!("{}.",h.fqdn),"domainId":zid,"value":h.txt,"type":"TXT","ttl":600}))).await?;
        id(&v["id"])?
    };
    send(request("PUT", &format!("domain/{zid}/publish"))).await?;
    Ok(record)
}
