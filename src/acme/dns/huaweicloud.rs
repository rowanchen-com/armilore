//! Huawei Cloud DNS v2, public zones. Only the records field is sent on
//! updates, preserving TTL and description.
use super::{DnsRecordHandle, HmacSha256, candidates, credential};
use crate::http_client::{self, HttpRequest};
use anyhow::{Context, Result, bail, ensure};
use hmac::{KeyInit, Mac};
use jiff::Timestamp;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const HOST: &str = "dns.cn-north-4.myhuaweicloud.com";

async fn request(
    creds: &Value,
    method: &str,
    path: &str,
    query: &str,
    data: Option<Value>,
) -> Result<Value> {
    let ak = credential(creds, "access_key")?;
    let sk = credential(creds, "secret_key")?;
    let body = data
        .map(|json| serde_json::to_vec(&json))
        .transpose()?
        .unwrap_or_default();
    let date = Timestamp::now().strftime("%Y%m%dT%H%M%SZ").to_string();
    let headers = format!("content-type:application/json\nhost:{HOST}\nx-sdk-date:{date}\n");
    let signed = "content-type;host;x-sdk-date";
    let digest = hex::encode(Sha256::digest(&body));
    // The canonical URI always has a trailing slash. The wire URI must
    // retain the API's actual path. All query fields below are sorted.
    let canonical = format!("{method}\n{path}/\n{query}\n{headers}\n{signed}\n{digest}");
    let hash = hex::encode(Sha256::digest(canonical.as_bytes()));
    let mut mac = HmacSha256::new_from_slice(sk.as_bytes())?;
    mac.update(format!("SDK-HMAC-SHA256\n{date}\n{hash}").as_bytes());
    let sig = hex::encode(mac.finalize().into_bytes());
    let mut url = format!("https://{HOST}{path}");
    if !query.is_empty() {
        url.push('?');
        url.push_str(query);
    }
    let req = HttpRequest::new(method, url)
        .header("Content-Type", "application/json")
        .header("X-Sdk-Date", date)
        .header(
            "Authorization",
            format!("SDK-HMAC-SHA256 Access={ak}, SignedHeaders={signed}, Signature={sig}"),
        )
        .body(body);
    let response = http_client::send(&req).await?;
    ensure!(
        (200..300).contains(&response.status),
        "Huawei Cloud DNS {method} failed (HTTP {})",
        response.status
    );
    if response.body.is_empty() {
        return Ok(Value::Null);
    }
    Ok(serde_json::from_slice(&response.body)?)
}

fn id(row: &Value) -> Result<&str> {
    row["id"]
        .as_str()
        .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        .context("invalid Huawei Cloud DNS ID")
}

fn matches_name(row: &Value, name: &str) -> bool {
    row["name"]
        .as_str()
        .is_some_and(|s| s.trim_end_matches('.').eq_ignore_ascii_case(name))
}

async fn zone_id(creds: &Value, domain: &str) -> Result<String> {
    for name in candidates(domain) {
        let query = format!("name={name}.&search_mode=equal&type=public");
        let result = request(creds, "GET", "/v2/zones", &query, None).await?;
        let rows = result["zones"]
            .as_array()
            .context("invalid Huawei Cloud DNS zone response")?;
        if let Some(zone) = rows.iter().find(|row| matches_name(row, name)) {
            return Ok(id(zone)?.to_owned());
        }
    }
    bail!("no public Huawei Cloud DNS zone found for {domain}")
}

async fn current(creds: &Value, path: &str, fqdn: &str) -> Result<Option<(String, Vec<String>)>> {
    let query = format!("name={fqdn}.&search_mode=equal&type=TXT");
    let result = request(creds, "GET", path, &query, None).await?;
    let rows = result["recordsets"]
        .as_array()
        .context("invalid Huawei Cloud DNS record list")?;
    ensure!(
        rows.len() <= 1 && result["links"]["next"].as_str().is_none_or(str::is_empty),
        "ambiguous Huawei Cloud DNS record sets"
    );
    let Some(row) = rows.first() else {
        return Ok(None);
    };
    ensure!(
        matches_name(row, fqdn) && row["type"] == "TXT",
        "unexpected Huawei Cloud DNS record"
    );
    let records: Vec<String> = serde_json::from_value(row["records"].clone())?;
    ensure!(!records.is_empty(), "empty Huawei Cloud DNS record");
    Ok(Some((id(row)?.to_owned(), records)))
}

pub(super) async fn create(
    creds: &Value,
    domain: &str,
    fqdn: &str,
    txt: &str,
) -> Result<(String, String)> {
    let zone = zone_id(creds, domain).await?;
    let path = format!("/v2/zones/{zone}/recordsets");
    let value = format!("\"{txt}\"");
    let record = if let Some((id, mut records)) = current(creds, &path, fqdn).await? {
        ensure!(
            !records.iter().any(|r| r == &value || r == txt),
            "Huawei Cloud DNS TXT value already exists"
        );
        records.push(value);
        request(
            creds,
            "PUT",
            &format!("{path}/{id}"),
            "",
            Some(json!({"records":records})),
        )
        .await?;
        id
    } else {
        let data = json!({"name":format!("{fqdn}."),"type":"TXT","ttl":60,"records":[value]});
        let created = request(creds, "POST", &path, "", Some(data)).await?;
        id(&created)?.to_owned()
    };
    Ok((zone, record))
}

pub(super) async fn cleanup(creds: &Value, record: &DnsRecordHandle) -> Result<()> {
    let path = format!("/v2/zones/{}/recordsets", record.zone_id);
    let Some((id, mut records)) = current(creds, &path, &record.fqdn).await? else {
        return Ok(());
    };
    ensure!(id == record.record_id, "Huawei Cloud DNS record replaced");
    let value = format!("\"{}\"", record.txt);
    let Some(pos) = records.iter().position(|v| v == &value || v == &record.txt) else {
        return Ok(());
    };
    records.remove(pos);
    let url = format!("{path}/{id}");
    if records.is_empty() {
        request(creds, "DELETE", &url, "", None).await?;
    } else {
        request(creds, "PUT", &url, "", Some(json!({"records":records}))).await?;
    }
    Ok(())
}
