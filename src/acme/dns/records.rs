//! Administrative record edits use the same credentials and request signing
//! as DNS-01. Re-read the reviewed page before changing a provider record.
use super::{aliyun_rpc, credential, dnspod_rpc, find_cloudflare_zone, resolver};
use crate::http_client::{self, HttpRequest};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const PAGE: u32 = 100;

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Action {
    List,
    Create,
    Update,
    Delete,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    action: Action,
    zone: String,
    page: u32,
    #[serde(default)]
    previous: Option<Record>,
    #[serde(default)]
    record: Option<Record>,
}
#[derive(Deserialize, Serialize, Clone, PartialEq)]
struct Record {
    id: String,
    name: String,
    kind: String,
    value: String,
    ttl: u32,
    priority: u16,
    #[serde(default)]
    line: String,
}

impl Record {
    fn validate(&self, zone: &str) -> Result<()> {
        let name = self.name.strip_prefix("*.").unwrap_or(&self.name);
        ensure!(
            matches!(name, "@" | "*")
                || (resolver::valid_name(name) && self.name.len() + zone.len() < 253),
            "invalid relative name"
        );
        ensure!(
            (60..=86400).contains(&self.ttl) || self.ttl == 1,
            "invalid TTL"
        );
        ensure!(
            !self.value.is_empty()
                && self.value.len() <= 4096
                && !self.value.chars().any(char::is_control),
            "invalid record value"
        );
        match self.kind.as_str() {
            "A" => {
                self.value.parse::<std::net::Ipv4Addr>()?;
            }
            "AAAA" => {
                self.value.parse::<std::net::Ipv6Addr>()?;
            }
            "MX" | "CNAME" => {
                crate::sites::nginx::normalize_domain(&self.value)?;
            }
            "TXT" => {}
            _ => bail!("unsupported record type"),
        }
        Ok(())
    }
}

fn number(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_str()?.parse().ok())
}
fn id(v: &Value) -> Result<String> {
    let s = v
        .as_str()
        .map(str::to_owned)
        .or_else(|| v.as_u64().map(|n| n.to_string()))
        .context("missing record ID")?;
    ensure!(
        !s.is_empty() && s.bytes().all(|c| c.is_ascii_alphanumeric()),
        "invalid record ID"
    );
    Ok(s)
}
fn parse(row: &Value, zone: &str, provider: &str) -> Result<Record> {
    let (key, host, kind, value, ttl, priority, line) = match provider {
        "cloudflare" => ("id", "name", "type", "content", "ttl", "priority", ""),
        "aliyun" => ("RecordId", "RR", "Type", "Value", "TTL", "Priority", "Line"),
        _ => ("RecordId", "Name", "Type", "Value", "TTL", "MX", "Line"),
    };
    let mut name = row[host].as_str().context("missing record name")?;
    if provider == "cloudflare" {
        name = if name == zone {
            "@"
        } else {
            name.strip_suffix(&format!(".{zone}"))
                .context("zone mismatch")?
        };
    }
    Ok(Record {
        id: id(&row[key])?,
        name: name.to_string(),
        kind: row[kind]
            .as_str()
            .context("missing record type")?
            .to_owned(),
        value: row[value]
            .as_str()
            .context("missing record content")?
            .to_owned(),
        ttl: number(&row[ttl]).unwrap_or(600).try_into()?,
        priority: number(&row[priority]).unwrap_or(0).try_into()?,
        line: row[line].as_str().unwrap_or("").to_string(),
    })
}

async fn cloud(
    token: &str,
    zone: &str,
    method: &str,
    tail: &str,
    data: Option<Value>,
) -> Result<Value> {
    let mut request = HttpRequest::new(
        method,
        format!("https://api.cloudflare.com/client/v4/zones/{zone}/dns_records{tail}"),
    )
    .header("Authorization", format!("Bearer {token}"));
    if let Some(data) = data {
        request = request
            .header("Content-Type", "application/json")
            .body(serde_json::to_vec(&data)?)
    }
    let resp = http_client::send(&request).await?;
    let body: Value = serde_json::from_slice(&resp.body)?;
    ensure!(
        resp.status < 300 && body["success"] == true,
        "Cloudflare request failed"
    );
    Ok(body)
}

impl Request {
    pub(crate) fn action(&self) -> &'static str {
        match self.action {
            Action::List => "dns.list",
            Action::Create => "dns.create",
            Action::Update => "dns.update",
            Action::Delete => "dns.delete",
        }
    }

    pub(crate) async fn execute(self, provider: &str, creds: &Value) -> Result<Value> {
        let zone = crate::sites::nginx::normalize_domain(&self.zone)?;
        ensure!(
            zone.contains('.') && (1..=1000).contains(&self.page),
            "invalid zone or page"
        );
        let page = self.page;
        let size = PAGE;
        let (key, secret) = match provider {
            "cloudflare" => (credential(creds, "api_token")?, ""),
            "aliyun" => (
                credential(creds, "access_key_id")?,
                credential(creds, "access_key_secret")?,
            ),
            "dnspod" => (
                credential(creds, "secret_id")?,
                credential(creds, "secret_key")?,
            ),
            _ => bail!("unsupported DNS provider"),
        };
        let mut zone_id = String::new();
        let data = match provider {
            "cloudflare" => {
                zone_id = match creds["zone_id"].as_str().filter(|v| !v.is_empty()) {
                    Some(v) => id(&json!(v))?,
                    None => id(&json!(find_cloudflare_zone(key, &zone).await?))?,
                };
                // A fixed zone token need not grant zone discovery. Check the
                // actual zone before accepting an empty page or an apex edit.
                let response = http_client::send(
                    &HttpRequest::new(
                        "GET",
                        format!("https://api.cloudflare.com/client/v4/zones/{zone_id}"),
                    )
                    .header("Authorization", format!("Bearer {key}")),
                )
                .await?;
                let info: Value = serde_json::from_slice(&response.body)?;
                ensure!(
                    info["success"] == true && info["result"]["name"] == zone,
                    "zone mismatch"
                );
                cloud(
                    key,
                    &zone_id,
                    "GET",
                    &format!("?page={page}&per_page={size}"),
                    None,
                )
                .await?["result"]
                    .clone()
            }
            "aliyun" => aliyun_rpc(
                key,
                secret,
                "DescribeDomainRecords",
                &[
                    ("DomainName", &zone),
                    ("PageNumber", &page.to_string()),
                    ("PageSize", &size.to_string()),
                ],
            )
            .await?["DomainRecords"]["Record"]
                .clone(),
            _ => dnspod_rpc(
                key,
                secret,
                "DescribeRecordList",
                json!({"Domain":zone,"Offset":(page-1)*size,"Limit":size}),
            )
            .await?["Response"]["RecordList"]
                .clone(),
        };
        let rows = data.as_array().context("missing records")?;
        let records = rows
            .iter()
            .filter(|r| {
                matches!(
                    r["type"].as_str().or_else(|| r["Type"].as_str()),
                    Some("A" | "AAAA" | "CNAME" | "TXT" | "MX")
                )
            })
            .map(|r| parse(r, &zone, provider))
            .collect::<Result<Vec<_>>>()?;
        if self.action == Action::List {
            return Ok(json!({"records":records,"more":rows.len()==size as usize}));
        }
        let create = self.action == Action::Create;
        let delete = self.action == Action::Delete;
        let previous = if create {
            None
        } else {
            Some(
                records
                    .iter()
                    .find(|r| Some(*r) == self.previous.as_ref())
                    .context("DNS record changed")?,
            )
        };
        let rid = previous.map(|r| r.id.as_str()).unwrap_or_default();
        let record = if delete {
            previous.context("missing record")?
        } else {
            let record = self.record.as_ref().context("missing record")?;
            record.validate(&zone)?;
            record
        };
        match provider {
            "cloudflare" => {
                let name = if record.name == "@" {
                    zone.clone()
                } else {
                    format!("{}.{}", record.name, zone)
                };
                let mut body =
                    json!({"name":name,"type":record.kind,"content":record.value,"ttl":record.ttl});
                if record.kind == "MX" {
                    body["priority"] = json!(record.priority);
                }
                cloud(
                    key,
                    &zone_id,
                    if delete {
                        "DELETE"
                    } else if create {
                        "POST"
                    } else {
                        "PATCH"
                    },
                    &if create {
                        String::new()
                    } else {
                        format!("/{rid}")
                    },
                    (!delete).then_some(body),
                )
                .await?;
            }
            "aliyun" => {
                let ttl = record.ttl.to_string();
                let priority = record.priority.to_string();
                let mut params = if create {
                    vec![("DomainName", zone.as_str())]
                } else {
                    vec![("RecordId", rid)]
                };
                if !delete {
                    params.extend([
                        ("TTL", ttl.as_str()),
                        ("Type", record.kind.as_str()),
                        ("RR", record.name.as_str()),
                        ("Value", record.value.as_str()),
                    ]);
                    if record.kind == "MX" {
                        params.push(("Priority", &priority));
                    }
                    if let Some(old) = previous
                        && !old.line.is_empty()
                    {
                        params.push(("Line", &old.line));
                    }
                }
                aliyun_rpc(
                    key,
                    secret,
                    if delete {
                        "DeleteDomainRecord"
                    } else if create {
                        "AddDomainRecord"
                    } else {
                        "UpdateDomainRecord"
                    },
                    &params,
                )
                .await?;
            }
            _ => {
                let mut body = json!({"Domain":zone});
                if !create {
                    body["RecordId"] = json!(rid.parse::<u64>()?);
                }
                if !delete {
                    body["SubDomain"] = json!(record.name);
                    body["RecordType"] = json!(record.kind);
                    body["Value"] = json!(record.value);
                    body["TTL"] = json!(record.ttl);
                    body["RecordLine"] = json!(
                        previous
                            .map(|r| r.line.as_str())
                            .filter(|v| !v.is_empty())
                            .unwrap_or("默认")
                    );
                    if record.kind == "MX" {
                        body["MX"] = json!(record.priority);
                    }
                }
                dnspod_rpc(
                    key,
                    secret,
                    if delete {
                        "DeleteRecord"
                    } else if create {
                        "CreateRecord"
                    } else {
                        "ModifyRecord"
                    },
                    body,
                )
                .await?;
            }
        }
        Ok(json!({"changed":true}))
    }
}
