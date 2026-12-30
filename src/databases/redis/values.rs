//! Bounded text editing. Collections use arrays of strings or pairs, so a
//! repeated field is detected before any mutation and names remain exact.
use super::{Reply, Wire, commit, key_ok};
use crate::databases::ProfileCreds;
use anyhow::{Context, Result, bail, ensure};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;

const MAX_COUNT: i64 = 512;
const MAX_TEXT: usize = 256 * 1024;

#[derive(Serialize)]
pub(crate) struct Document {
    kind: String,
    ttl_ms: i64,
    length: Option<i64>,
    protected_fields: bool,
    value: Option<String>,
    pub(super) revision: Option<String>,
}

pub(crate) async fn read(
    p: &ProfileCreds,
    db: u16,
    server_id: Option<&str>,
    key: &str,
) -> Result<Document> {
    ensure!(key_ok(key), "invalid Redis key");
    let mut wire = super::selected(p, db, server_id).await?;
    let kind = wire.command(&["TYPE", key]).await?.text()?;
    fetch(&mut wire, key, &kind).await
}

pub(super) async fn fetch(wire: &mut Wire, key: &str, kind: &str) -> Result<Document> {
    ensure!(kind != "none", "Redis key no longer exists");
    let ttl_ms = wire.command(&["PTTL", key]).await?.number()?;
    ensure!(ttl_ms >= -1, "Redis key expired");
    let mut doc = Document {
        kind: kind.to_owned(),
        ttl_ms,
        length: None,
        protected_fields: false,
        value: None,
        revision: None,
    };
    let (count, read) = match kind {
        "string" => ("STRLEN", vec!["GETRANGE", key, "0", "262144"]),
        "list" => ("LLEN", vec!["LRANGE", key, "0", "512"]),
        "set" => ("SCARD", vec!["SMEMBERS", key]),
        "hash" => ("HLEN", vec!["HGETALL", key]),
        "zset" => ("ZCARD", vec!["ZRANGE", key, "0", "512", "WITHSCORES"]),
        _ => return Ok(doc),
    };
    let length = wire.command(&[count, key]).await?.number()?;
    doc.length = Some(length);
    let limit = if kind == "string" {
        MAX_TEXT as i64
    } else {
        MAX_COUNT
    };
    if length > limit {
        if kind == "string" {
            let prefix = wire.command(&["GETRANGE", key, "0", "4095"]).await?;
            if let Reply::Bytes(bytes) = prefix {
                // Avoid cutting a UTF-8 character at the preview boundary.
                let end = match std::str::from_utf8(&bytes) {
                    Ok(_) => bytes.len(),
                    Err(e) if e.error_len().is_none() => e.valid_up_to(),
                    Err(_) => return Ok(doc),
                };
                let preview = std::str::from_utf8(&bytes[..end])?;
                if !preview.contains('\0') {
                    doc.value = Some(preview.to_owned());
                }
            }
        }
        return Ok(doc);
    }
    let text = if kind == "string" {
        let Reply::Bytes(bytes) = wire.command(&read).await? else {
            bail!("Redis key changed")
        };
        ensure!(
            bytes.len() as i64 == length,
            "Redis key changed, reload and retry"
        );
        if bytes.contains(&0) {
            return Ok(doc);
        }
        let Ok(value) = String::from_utf8(bytes) else {
            return Ok(doc);
        };
        value
    } else {
        wire.queue(&["MEMORY", "USAGE", key, "SAMPLES", "0"])?;
        if wire.reply().await?.number().is_ok_and(|n| n > 1024 * 1024) {
            return Ok(doc);
        }
        let fields = wire.command(&read).await?.array()?;
        let mut values = Vec::with_capacity(fields.len());
        for field in fields {
            let Ok(text) = field.text() else {
                return Ok(doc);
            };
            values.push(text);
        }
        ensure!(length > 0, "Redis key expired");
        if matches!(kind, "hash" | "zset") {
            let (pairs, remainder) = values.as_chunks_mut::<2>();
            ensure!(
                remainder.is_empty() && pairs.len() as i64 == length,
                "Redis fields changed, reload and retry"
            );
            if kind == "hash" {
                pairs.sort_unstable();
                // Staging via HSET + RENAME replaces every field. Never discard
                // independent field expirations or write when ACL hides them.
                let count = pairs.len().to_string();
                let mut args = vec!["HPTTL", key, "FIELDS", count.as_str()];
                args.extend(pairs.iter().map(|pair| pair[0].as_str()));
                wire.queue(&args)?;
                doc.protected_fields = match wire.reply().await? {
                    Reply::Unsupported => false, // Pre-field-expiry servers.
                    Reply::Array(ttls) => {
                        ttls.len() != pairs.len()
                            || !ttls.iter().all(|ttl| matches!(ttl, Reply::Integer(-1)))
                    }
                    _ => true,
                };
            }
            serde_json::to_string(pairs)?
        } else {
            ensure!(
                values.len() as i64 == length,
                "Redis members changed, reload and retry"
            );
            if kind == "set" {
                values.sort_unstable();
            }
            serde_json::to_string(&values)?
        }
    };
    if text.len() <= MAX_TEXT {
        if doc.protected_fields {
            doc.value = Some(text);
            return Ok(doc);
        }
        let mut hash = Sha256::new();
        hash.update(kind.as_bytes());
        hash.update([0]);
        hash.update(text.as_bytes());
        doc.revision = Some(hex::encode(hash.finalize()));
        doc.value = Some(text);
    }
    Ok(doc)
}

fn collection(kind: &str, value: &str) -> Result<(&'static str, Vec<String>)> {
    let mut unique = HashSet::new();
    match kind {
        "list" | "set" => {
            let entries: Vec<String> =
                serde_json::from_str(value).context("expected an array of strings")?;
            ensure!(
                (1..=MAX_COUNT as usize).contains(&entries.len()),
                "expected 1–512 members"
            );
            if kind == "set" {
                for v in &entries {
                    ensure!(unique.insert(v.clone()), "duplicate set member");
                }
            }
            Ok((if kind == "set" { "SADD" } else { "RPUSH" }, entries))
        }
        "hash" | "zset" => {
            let pairs: Vec<[String; 2]> =
                serde_json::from_str(value).context("expected an array of string pairs")?;
            ensure!(
                (1..=MAX_COUNT as usize).contains(&pairs.len()),
                "expected 1–512 pairs"
            );
            let mut args = Vec::with_capacity(pairs.len() * 2);
            for [field, v] in pairs {
                ensure!(
                    unique.insert(field.clone()),
                    "duplicate Redis field or member"
                );
                if kind == "zset" {
                    ensure!(
                        v.parse::<f64>().is_ok_and(f64::is_finite),
                        "invalid sorted-set score"
                    );
                    args.extend([v, field]);
                } else {
                    args.extend([field, v]);
                }
            }
            Ok((if kind == "hash" { "HSET" } else { "ZADD" }, args))
        }
        _ => bail!("unsupported Redis value type"),
    }
}

// Build the whole replacement before publishing. Never delete the existing
// collection on a failed write. Redis freezes the clock during a script.
// The command comes only from collection() above, never from request text.
const PUBLISH: &str = r#"
local ttl = tonumber(ARGV[2])
if ttl == -1 then
    ttl = redis.call('PTTL',KEYS[1])
    if ttl == -2 or ttl == 0 then return 0 end
elseif redis.call('EXISTS',KEYS[1]) ~= 0 then
    return 0
end
if redis.call('EXISTS',KEYS[2]) ~= 0 then return 0 end
if redis.acl_check_cmd then
    if not redis.acl_check_cmd('DEL',KEYS[2])
        or not redis.acl_check_cmd('RENAME',KEYS[2],KEYS[1])
        or (ttl > 0 and not redis.acl_check_cmd('PEXPIRE',KEYS[2],ttl)) then
        return redis.error_reply('NOPERM collection replacement denied')
    end
end
redis.call(ARGV[1],KEYS[2],unpack(ARGV,3))
if ttl > 0 then
    local ret = redis.pcall('PEXPIRE',KEYS[2],ttl)
    if ret ~= 1 then
        redis.call('DEL',KEYS[2])
        return redis.error_reply('ERR expiry rejected')
    end
end
local ret = redis.pcall('RENAME',KEYS[2],KEYS[1])
if ret.err then
    redis.call('DEL',KEYS[2])
    return ret
end
return 1
"#;

pub(super) async fn save(
    wire: &mut Wire,
    key: &str,
    kind: &str,
    value: &str,
    create: Option<u32>,
) -> Result<()> {
    ensure!(value.len() <= MAX_TEXT, "Redis text exceeds 256 KiB");
    if kind == "string" {
        let result = match create {
            Some(0) => commit(wire, &["SET", key, value, "NX"]).await?,
            Some(seconds) => {
                commit(wire, &["SET", key, value, "NX", "EX", &seconds.to_string()]).await?
            }
            None => commit(wire, &["SET", key, value, "XX", "KEEPTTL"]).await?,
        };
        return result.ok();
    }
    let (command, values) = collection(kind, value)?;
    if create == Some(0) {
        let mut parts = vec![command, key];
        parts.extend(values.iter().map(String::as_str));
        ensure!(
            commit(wire, &parts).await?.number()? > 0,
            "empty collection"
        );
        return Ok(());
    }
    let staging = format!("{}:armilore:{}", key, uuid::Uuid::new_v4().simple());
    let millis = create.map_or(-1, |s| i64::from(s) * 1000).to_string();
    let mut parts = vec![
        "EVAL",
        PUBLISH,
        "2",
        key,
        staging.as_str(),
        command,
        millis.as_str(),
    ];
    parts.extend(values.iter().map(String::as_str));
    ensure!(
        commit(wire, &parts).await?.number()? == 1,
        "Redis key changed before publication"
    );
    Ok(())
}
