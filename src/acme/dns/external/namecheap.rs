//! Namecheap only offers a replace-all API. Refuse an incomplete read or
//! unsupported record rather than overwriting the zone with a partial list.
use super::{DnsRecordHandle, HttpRequest, bytes, credential};
use anyhow::{Context, Result, bail, ensure};
use quick_xml::{Reader, events::Event};
use serde_json::Value;
use std::collections::BTreeMap;

type Row = BTreeMap<String, String>;
#[derive(Default, PartialEq)]
struct Hosts {
    rows: Vec<Row>,
    email: Option<String>,
}
async fn request(c: &Value, zone: &str, write: Option<&Hosts>) -> Result<Hosts> {
    let (sld, tld) = zone.split_once('.').context("invalid zone")?;
    let user = credential(c, "api_user")?;
    let method = if write.is_some() {
        "setHosts"
    } else {
        "getHosts"
    };
    let data = {
        let mut f = url::form_urlencoded::Serializer::new(String::new());
        f.append_pair("ApiUser", user)
            .append_pair("UserName", user)
            .append_pair("ApiKey", credential(c, "api_key")?)
            .append_pair("ClientIp", credential(c, "client_ip")?)
            .append_pair("Command", &format!("namecheap.domains.dns.{method}"))
            .append_pair("SLD", sld)
            .append_pair("TLD", tld);
        if let Some(hosts) = write {
            if let Some(kind) = &hosts.email {
                f.append_pair("EmailType", kind);
            }
            for (i, row) in hosts.rows.iter().enumerate() {
                for (key, param) in [
                    ("Name", "HostName"),
                    ("Type", "RecordType"),
                    ("Address", "Address"),
                    ("MXPref", "MXPref"),
                    ("TTL", "TTL"),
                ] {
                    if let Some(val) = row.get(key) {
                        f.append_pair(&format!("{param}{}", i + 1), val);
                    }
                }
            }
        }
        f.finish()
    };
    let req = HttpRequest::new("POST", "https://api.namecheap.com/xml.response")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(data);
    let response = bytes(req).await?;
    parse(&response, zone, write.is_some()).map_err(|_| {
        anyhow::anyhow!(
            "Namecheap rejected the operation or returned a zone that cannot be safely replaced"
        )
    })
}
fn parse(input: &[u8], zone: &str, write: bool) -> Result<Hosts> {
    let mut reader = Reader::from_reader(input);
    let mut hosts = Hosts::default();
    let (mut ok, mut done) = (false, false);
    loop {
        match reader.read_event()? {
            Event::Start(node) | Event::Empty(node) => {
                let mut row = Row::new();
                for a in node.attributes() {
                    let a = a?;
                    row.insert(
                        std::str::from_utf8(a.key.as_ref())?.to_owned(),
                        a.decode_and_unescape_value(reader.decoder())?.into_owned(),
                    );
                }
                let val = |k: &str| row.get(k).map(String::as_str).unwrap_or_default();
                match node.local_name().as_ref() {
                    b"ApiResponse" => ok = val("Status") == "OK",
                    b"DomainDNSSetHostsResult" if write => {
                        done = val("IsSuccess").eq_ignore_ascii_case("true")
                    }
                    b"DomainDNSGetHostsResult" if !write => {
                        ensure!(
                            val("Domain").eq_ignore_ascii_case(zone)
                                && val("IsUsingOurDNS").eq_ignore_ascii_case("true"),
                            "wrong zone"
                        );
                        if !val("EmailType").is_empty() {
                            hosts.email = Some(val("EmailType").to_owned());
                        }
                        done = true;
                    }
                    b"Host" | b"host" if !write => {
                        ensure!(
                            done && matches!(
                                val("Type"),
                                "A" | "AAAA" | "ALIAS" | "CNAME" | "MX" | "MXE" | "NS" | "TXT"
                            ) && !val("Name").is_empty()
                                && !val("Address").is_empty()
                                && !val("TTL").is_empty()
                                && !val("IsDDNSEnabled").eq_ignore_ascii_case("true")
                                && !val("IsActive").eq_ignore_ascii_case("false"),
                            "unsupported record"
                        );
                        hosts.rows.push(row);
                    }
                    _ => {}
                }
            }
            Event::DocType(_) => bail!("unexpected XML document type"),
            Event::Eof => break,
            _ => {}
        }
    }
    ensure!(ok && done, "missing DNS result");
    Ok(hosts)
}
pub(super) async fn change(
    h: &DnsRecordHandle,
    c: &Value,
    host: &str,
    remove: bool,
) -> Result<String> {
    let mut hosts = request(c, &h.zone_id, None).await?;
    let idx = hosts.rows.iter().position(|row| {
        row["Name"].eq_ignore_ascii_case(host) && row["Type"] == "TXT" && row["Address"] == h.txt
    });
    if remove {
        let Some(i) = idx else {
            return Ok(String::new());
        };
        hosts.rows.remove(i);
    } else {
        ensure!(idx.is_none(), "challenge already exists");
        hosts.rows.push(Row::from([
            ("Name".into(), host.into()),
            ("Type".into(), "TXT".into()),
            ("Address".into(), h.txt.clone()),
            ("TTL".into(), "600".into()),
        ]));
    }
    request(c, &h.zone_id, Some(&hosts)).await?;
    Ok(String::new())
}
