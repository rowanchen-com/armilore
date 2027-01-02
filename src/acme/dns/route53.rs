//! Public Route 53 zones with simple TXT record sets. A transactional
//! DELETE + CREATE requires the old set (including TTL) to match exactly.
use super::{DnsRecordHandle, candidates, credential};
use crate::http_client::{self, HttpRequest};
use crate::ops::aws::AwsSigner;
use anyhow::{Context, Result, bail, ensure};
use jiff::Timestamp;
use serde_json::Value;
use sha2::{Digest, Sha256};

const HOST: &str = "route53.amazonaws.com";
const API: &str = "/2013-04-01";
const CONTENT_TYPE: &str = "application/xml";

async fn request(creds: &Value, path: &str, query: &str, body: String) -> Result<String> {
    let method = if body.is_empty() { "GET" } else { "POST" };
    let date = Timestamp::now().strftime("%Y%m%dT%H%M%SZ").to_string();
    let hash = hex::encode(Sha256::digest(body.as_bytes()));
    let signer = AwsSigner {
        service: "route53",
        region: "us-east-1",
        access_key: credential(creds, "access_key_id")?,
        secret_key: credential(creds, "secret_access_key")?,
        content_type: Some(CONTENT_TYPE),
    };
    let auth = signer.sign_v4(method, HOST, path, query, &hash, &date)?;
    let mut url = format!("https://{HOST}{path}");
    if !query.is_empty() {
        url.push('?');
        url.push_str(query);
    }
    let req = HttpRequest::new(method, url)
        .header("x-amz-date", date)
        .header("x-amz-content-sha256", hash)
        .header("Authorization", auth)
        .header("Content-Type", CONTENT_TYPE)
        .body(body.into_bytes());
    let res = http_client::send(&req).await?;
    ensure!(
        res.status == 200,
        "Route 53 {method} failed (HTTP {})",
        res.status
    );
    Ok(String::from_utf8(res.body)?)
}

// The Route 53 REST XML elements used here are unprefixed. Keep the escaped
// contents of TXT Value elements intact so unrelated data round-trips exactly.
fn elements<'a>(xml: &'a str, tag: &str) -> Result<Vec<&'a str>> {
    let start = format!("<{tag}>");
    let end = format!("</{tag}>");
    xml.split(&start)
        .skip(1)
        .map(|part| {
            part.split_once(&end)
                .map(|p| p.0)
                .context("incomplete Route 53 response")
        })
        .collect()
}

fn element<'a>(xml: &'a str, tag: &str) -> Result<&'a str> {
    let values = elements(xml, tag)?;
    ensure!(values.len() == 1, "invalid Route 53 {tag} response");
    Ok(values[0].trim())
}

fn resource_id(raw: &str) -> Result<String> {
    let id = raw.rsplit('/').next().unwrap_or_default();
    ensure!(
        !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric()),
        "invalid Route 53 ID"
    );
    Ok(id.to_owned())
}

async fn zone_id(creds: &Value, domain: &str) -> Result<String> {
    if let Some(id) = creds["zone_id"].as_str() {
        return resource_id(id);
    }
    for name in candidates(domain) {
        let response = request(
            creds,
            &format!("{API}/hostedzonesbyname"),
            &format!("dnsname={name}.&maxitems=100"),
            String::new(),
        )
        .await?;
        let mut found = None;
        for zone in elements(&response, "HostedZone")? {
            // Hosted zone feature metadata can contain a nested Name.
            let (_, details) = zone
                .split_once("</Id>")
                .context("invalid Route 53 hosted zone")?;
            if !element(details, "Name")?
                .trim_end_matches('.')
                .eq_ignore_ascii_case(name)
                || element(zone, "PrivateZone")? != "false"
            {
                continue;
            }
            ensure!(
                found.is_none(),
                "multiple public Route 53 zones, specify a zone ID"
            );
            found = Some(resource_id(element(zone, "Id")?)?);
        }
        if let Some(id) = found {
            return Ok(id);
        }
    }
    bail!("no public Route 53 zone found for {domain}")
}

fn current(xml: &str, fqdn: &str) -> Result<(u32, Vec<String>)> {
    let sets = elements(xml, "ResourceRecordSet")?;
    let Some(set) = sets.first() else {
        ensure!(xml.contains("<ResourceRecordSets"), "invalid Route 53 list");
        return Ok((60, vec![]));
    };
    if element(set, "Type")? != "TXT"
        || !element(set, "Name")?
            .trim_end_matches('.')
            .eq_ignore_ascii_case(fqdn)
    {
        return Ok((60, vec![]));
    }
    ensure!(
        ![
            "<SetIdentifier>",
            "<HealthCheckId>",
            "<TrafficPolicyInstanceId>",
            "<MultiValueAnswer>true",
            "<AliasTarget>"
        ]
        .iter()
        .any(|tag| set.contains(*tag)),
        "cannot modify a routed Route 53 TXT set"
    );
    let ttl = element(set, "TTL")?.parse::<u32>()?;
    let mut records = Vec::new();
    for record in elements(set, "ResourceRecord")? {
        let value = element(record, "Value")?;
        ensure!(!value.contains('<'), "unsupported Route 53 TXT encoding");
        records.push(value.to_owned());
    }
    ensure!(!records.is_empty(), "invalid Route 53 TXT set");
    Ok((ttl, records))
}

fn action(op: &str, fqdn: &str, ttl: u32, values: &[String]) -> String {
    if values.is_empty() {
        return String::new();
    }
    let records = values
        .iter()
        .map(|value| format!("<ResourceRecord><Value>{value}</Value></ResourceRecord>"))
        .collect::<String>();
    format!(
        "<Change><Action>{op}</Action><ResourceRecordSet><Name>{fqdn}.</Name><Type>TXT</Type><TTL>{ttl}</TTL><ResourceRecords>{records}</ResourceRecords></ResourceRecordSet></Change>"
    )
}

async fn change(
    creds: &Value,
    zone: &str,
    fqdn: &str,
    txt: &str,
    add: bool,
) -> Result<Option<String>> {
    let path = format!("{API}/hostedzone/{zone}/rrset");
    let response = request(
        creds,
        &path,
        &format!("maxitems=1&name={fqdn}.&type=TXT"),
        String::new(),
    )
    .await?;
    let (ttl, mut values) = current(&response, fqdn)?;
    let before = action("DELETE", fqdn, ttl, &values);
    let pos = values.iter().position(|v| {
        let unquoted = v
            .replace("&quot;", "\"")
            .replace("&#34;", "\"")
            .replace("&#x22;", "\"");
        unquoted.trim_matches('"') == txt
    });
    if add {
        ensure!(pos.is_none(), "Route 53 TXT value already exists");
        values.push(format!("\"{txt}\""));
    } else if let Some(index) = pos {
        values.remove(index);
    } else {
        return Ok(None);
    }
    let after = action("CREATE", fqdn, ttl, &values);
    let body = format!(
        r#"<ChangeResourceRecordSetsRequest xmlns="https://route53.amazonaws.com/doc/2013-04-01/"><ChangeBatch><Changes>{before}{after}</Changes></ChangeBatch></ChangeResourceRecordSetsRequest>"#
    );
    let response = request(creds, &path, "", body).await?;
    Ok(Some(resource_id(element(&response, "Id")?)?))
}

pub(super) async fn create(
    creds: &Value,
    domain: &str,
    fqdn: &str,
    txt: &str,
) -> Result<(String, String)> {
    let zone = zone_id(creds, domain).await?;
    let id = change(creds, &zone, fqdn, txt, true)
        .await?
        .context("missing Route 53 change")?;
    Ok((zone, id))
}

pub(super) async fn wait(creds: &Value, id: &str) -> Result<()> {
    for _ in 0..30 {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        let xml = request(creds, &format!("{API}/change/{id}"), "", String::new()).await?;
        if element(&xml, "Status")? == "INSYNC" {
            return Ok(());
        }
    }
    bail!("Route 53 change propagation timed out")
}

pub(super) async fn cleanup(creds: &Value, record: &DnsRecordHandle) -> Result<()> {
    if let Some(id) = change(creds, &record.zone_id, &record.fqdn, &record.txt, false).await? {
        wait(creds, &id).await?;
    }
    Ok(())
}
