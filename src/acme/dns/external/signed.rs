use super::{DnsRecordHandle, HttpRequest, body, credential, form, id, segment, send};
use crate::ops::uri::component;
use anyhow::{Context, Result, ensure};
use hmac::{KeyInit, Mac};
use jiff::Timestamp;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub(super) async fn west(
    h: &DnsRecordHandle,
    c: &Value,
    host: &str,
    remove: bool,
) -> Result<String> {
    let user = credential(c, "username")?;
    let time = Timestamp::now().as_millisecond().to_string();
    // WestCN v2 requires this exact legacy token format.
    let token = format!(
        "{:x}",
        md5::compute(format!("{user}{}{time}", credential(c, "api_password")?).as_bytes())
    );
    let mut fields = vec![
        ("username", user),
        ("time", time.as_str()),
        ("token", &token),
        ("domain", &h.zone_id),
    ];
    let action = if remove {
        fields.push(("id", segment(&h.record_id)?));
        "deldnsrecord"
    } else {
        fields.extend([
            ("host", host),
            ("type", "TXT"),
            ("value", h.txt.as_str()),
            ("ttl", "600"),
            ("level", "10"),
        ]);
        "adddnsrecord"
    };
    let v = send(form(
        HttpRequest::new(
            "POST",
            format!("https://api.west.cn/api/v2/domain/?act={action}"),
        ),
        fields,
    ))
    .await?;
    ensure!(v["result"] == 200, "WestCN record operation failed");
    if remove {
        Ok(String::new())
    } else {
        id(&v["data"]["id"])
    }
}

fn mac(key: &[u8], data: &str) -> Result<Vec<u8>> {
    let mut m = super::super::HmacSha256::new_from_slice(key)?;
    m.update(data.as_bytes());
    Ok(m.finalize().into_bytes().to_vec())
}

pub(super) async fn volc(
    h: &DnsRecordHandle,
    c: &Value,
    host: &str,
    remove: bool,
) -> Result<String> {
    let action = if remove {
        "DeleteRecord"
    } else {
        "CreateRecord"
    };
    let query = format!("Action={action}&Version=2018-08-01");
    let payload = if remove {
        json!({"RecordID":segment(&h.record_id)?})
    } else {
        json!({"Host":host,"Line":"default","TTL":600,"Type":"TXT","Value":h.txt,"Weight":1,"ZID":credential(c,"zid")?.parse::<u64>()?})
    }
    .to_string();
    let timestamp = Timestamp::now().strftime("%Y%m%dT%H%M%SZ").to_string();
    let day = &timestamp[..8];
    let hash = hex::encode(Sha256::digest(payload.as_bytes()));
    let headers = "content-type;host;x-content-sha256;x-date";
    let canonical = format!(
        "POST\n/\n{query}\ncontent-type:application/json\nhost:dns.volcengineapi.com\nx-content-sha256:{hash}\nx-date:{timestamp}\n\n{headers}\n{hash}"
    );
    let scope = format!("{day}/cn-north-1/DNS/request");
    let message = format!(
        "HMAC-SHA256\n{timestamp}\n{scope}\n{}",
        hex::encode(Sha256::digest(canonical.as_bytes()))
    );
    let mut k = credential(c, "secret_key")?.as_bytes().to_vec();
    for piece in [day, "cn-north-1", "DNS", "request"] {
        k = mac(&k, piece)?;
    }
    let signature = hex::encode(mac(&k, &message)?);
    let access = credential(c, "access_key")?;
    let auth = format!(
        "HMAC-SHA256 Credential={access}/{scope}, SignedHeaders={headers}, Signature={signature}"
    );
    let result = send(
        HttpRequest::new("POST", format!("https://dns.volcengineapi.com/?{query}"))
            .header("Content-Type", "application/json")
            .header("X-Date", timestamp)
            .header("X-Content-Sha256", hash)
            .header("Authorization", auth)
            .body(payload),
    )
    .await?;
    ensure!(
        result["ResponseMetadata"]["Error"].is_null(),
        "Volcengine record operation failed"
    );
    if remove {
        Ok(String::new())
    } else {
        id(&result["Result"]["RecordID"])
    }
}

async fn bce(
    c: &Value,
    method: &str,
    path: &str,
    query: &str,
    data: Option<Value>,
) -> Result<Value> {
    let date = Timestamp::now().strftime("%Y-%m-%dT%H:%M:%SZ").to_string();
    let prefix = format!("bce-auth-v1/{}/{date}/1800", credential(c, "access_key")?);
    let key = hex::encode(mac(credential(c, "secret_key")?.as_bytes(), &prefix)?);
    let request = format!("{method}\n{path}\n{query}\nhost:dns.baidubce.com");
    let signature = hex::encode(mac(key.as_bytes(), &request)?);
    let mut url = format!("https://dns.baidubce.com{path}");
    if !query.is_empty() {
        url.push('?');
        url.push_str(query);
    }
    let req =
        HttpRequest::new(method, url).header("Authorization", format!("{prefix}/host/{signature}"));
    send(if let Some(payload) = data {
        body(req, payload)
    } else {
        req
    })
    .await
}

async fn match_record(c: &Value, path: &str, host: &str, txt: &str) -> Result<Option<String>> {
    let result = bce(
        c,
        "GET",
        path,
        &format!("maxKeys=1000&rr={}", component(host)),
        None,
    )
    .await?;
    ensure!(result["isTruncated"] != true, "incomplete DNS record list");
    let records = result["records"]
        .as_array()
        .context("missing DNS records")?;
    records
        .iter()
        .find(|row| row["rr"] == host && row["type"] == "TXT" && row["value"] == txt)
        .map(|row| id(&row["id"]))
        .transpose()
}
pub(super) async fn baidu(
    h: &DnsRecordHandle,
    c: &Value,
    host: &str,
    remove: bool,
) -> Result<String> {
    let path = format!("/v1/dns/zone/{}/record", h.zone_id);
    let existing = match_record(c, &path, host, &h.txt).await?;
    if remove {
        if existing.as_deref() == Some(h.record_id.as_str()) {
            bce(
                c,
                "DELETE",
                &format!("{path}/{}", segment(&h.record_id)?),
                "",
                None,
            )
            .await?;
        }
        return Ok(String::new());
    }
    ensure!(existing.is_none(), "challenge already exists");
    bce(
        c,
        "POST",
        &path,
        "",
        Some(json!({"rr":host,"type":"TXT","value":h.txt,"ttl":600})),
    )
    .await?;
    for _ in 0..4 {
        if let Some(record) = match_record(c, &path, host, &h.txt).await? {
            return Ok(record);
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    anyhow::bail!("Baidu Cloud did not confirm the TXT record")
}
