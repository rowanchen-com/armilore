//! GoDaddy Domains v1. Append through PATCH, then read the current TXT
//! records for this owner only before removing the challenge.
use super::{DnsRecordHandle, candidates, credential, relative_record};
use crate::http_client::{self, HttpRequest};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};

async fn request(creds: &Value, method: &str, path: &str, body: Option<Value>) -> Result<Value> {
    let token = credential(creds, "api_token")?;
    let mut req = HttpRequest::new(method, format!("https://api.godaddy.com/v1/domains{path}"))
        .header("Authorization", format!("Bearer {token}"));
    if let Some(body) = body {
        req = req
            .header("Content-Type", "application/json")
            .body(serde_json::to_vec(&body)?);
    }
    let res = http_client::send(&req).await?;
    ensure!(
        (200..300).contains(&res.status),
        "GoDaddy DNS {method} failed (HTTP {})",
        res.status
    );
    if res.body.is_empty() {
        return Ok(Value::Null);
    }
    Ok(serde_json::from_slice(&res.body)?)
}

async fn find_zone(creds: &Value, domain: &str) -> Result<String> {
    let mut path = "?limit=1000".to_owned();
    let mut best = String::new();
    for _ in 0..100 {
        let result = request(creds, "GET", &path, None).await?;
        let rows = result.as_array().context("invalid GoDaddy domain list")?;
        for name in rows.iter().filter_map(|row| row["domain"].as_str()) {
            if name.len() > best.len() && candidates(domain).any(|s| s.eq_ignore_ascii_case(name)) {
                best = name.to_ascii_lowercase();
            }
        }
        if rows.len() < 1000 || best == domain {
            ensure!(!best.is_empty(), "no GoDaddy domain found for {domain}");
            return Ok(best);
        }
        let marker = rows
            .last()
            .and_then(|row| row["domain"].as_str())
            .context("invalid GoDaddy domain marker")?;
        path = format!("?limit=1000&marker={}", super::encode(marker));
    }
    bail!("GoDaddy domain list too large")
}

#[derive(Deserialize)]
struct Txt {
    name: String,
    #[serde(rename = "type")]
    kind: String,
    ttl: u32,
    data: String,
}

async fn records(creds: &Value, zone: &str, name: &str) -> Result<Vec<Txt>> {
    let mut values = Vec::new();
    loop {
        let path = format!(
            "/{zone}/records/TXT/{name}?limit=100&offset={}",
            values.len()
        );
        let rows: Vec<Txt> = serde_json::from_value(request(creds, "GET", &path, None).await?)?;
        ensure!(
            rows.iter()
                .all(|r| r.name.eq_ignore_ascii_case(name) && r.kind == "TXT"),
            "unexpected GoDaddy TXT owner"
        );
        let complete = rows.len() < 100;
        values.extend(rows);
        if complete {
            return Ok(values);
        }
        ensure!(values.len() < 10_000, "GoDaddy record list too large");
    }
}

pub(super) async fn create(
    creds: &Value,
    domain: &str,
    fqdn: &str,
    txt: &str,
) -> Result<(String, String)> {
    let zone = find_zone(creds, domain).await?;
    let name = relative_record(fqdn, &zone)?;
    let existing = records(creds, &zone, name).await?;
    ensure!(
        !existing.iter().any(|r| r.data == txt),
        "GoDaddy TXT value already exists"
    );
    let ttl = existing.first().map_or(600, |r| r.ttl);
    let body = json!([{"name":name,"type":"TXT","ttl":ttl,"data":txt}]);
    request(creds, "PATCH", &format!("/{zone}/records"), Some(body)).await?;
    Ok((zone, name.to_owned()))
}

pub(super) async fn cleanup(creds: &Value, record: &DnsRecordHandle) -> Result<()> {
    let zone = &record.zone_id;
    let name = &record.record_id;
    let mut values = records(creds, zone, name).await?;
    let Some(index) = values.iter().position(|r| r.data == record.txt) else {
        return Ok(());
    };
    values.remove(index);
    let path = format!("/{zone}/records/TXT/{name}");
    if values.is_empty() {
        request(creds, "DELETE", &path, None).await?;
    } else {
        let keep: Vec<_> = values
            .iter()
            .map(|r| json!({"data":r.data,"ttl":r.ttl}))
            .collect();
        request(creds, "PUT", &path, Some(Value::Array(keep))).await?;
    }
    Ok(())
}
