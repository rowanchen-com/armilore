//! Keyspace tools shared by single-node servers speaking the Redis protocol.
//! The UI supplies typed operations on a saved profile or a managed instance, never raw commands.
mod values;
mod wire;

use super::ProfileCreds;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::time::Duration;
use tokio::time::timeout;
use wire::{Reply, Wire};

pub(crate) async fn bounded<T>(work: impl Future<Output = Result<T>>) -> Result<T> {
    timeout(Duration::from_secs(15), work)
        .await
        .context("Redis timed out, refresh before retrying")?
}

pub(crate) async fn ping(p: &ProfileCreds) -> Result<String> {
    bounded(async { Wire::open(p, 0).await?.command(&["PING"]).await?.text() }).await
}
pub(super) async fn rotate(p: &ProfileCreds, next: &str) -> Result<()> {
    ensure!(
        matches!(p.connection.username.as_str(), "" | "default"),
        "only the default Redis account supports requirepass"
    );
    bounded(async {
        let mut wire = Wire::open(p, 0).await?;
        wire.command(&["CONFIG", "SET", "requirepass", next])
            .await?
            .ok()?;
        if wire
            .command(&["CONFIG", "REWRITE"])
            .await
            .and_then(Reply::ok)
            .is_err()
        {
            wire.command(&["CONFIG", "SET", "requirepass", &p.password])
                .await?
                .ok()?;
            anyhow::bail!("could not persist the new Redis password")
        }
        Ok(())
    })
    .await
}

pub(super) async fn metrics(p: &ProfileCreds) -> Result<serde_json::Value> {
    use serde_json::json;
    bounded(async {
        let output = Wire::open(p, 0).await?.command(&["INFO"]).await?.text()?;
        let mut report = json!({});
        for line in output.lines() {
            let Some((key, value)) = line.split_once(':') else {
                continue;
            };
            if matches!(
                key,
                "used_memory"
                    | "mem_fragmentation_ratio"
                    | "keyspace_hits"
                    | "keyspace_misses"
                    | "connected_clients"
                    | "instantaneous_ops_per_sec"
                    | "uptime_in_seconds"
            ) {
                report[key] = json!(value.parse::<f64>()?);
            } else if key
                .strip_prefix("db")
                .is_some_and(|db| db.parse::<u16>().is_ok())
                && let Some(n) = value
                    .strip_prefix("keys=")
                    .and_then(|v| v.split(',').next())
            {
                report[key] = json!(n.parse::<u64>()?);
            }
        }
        let hits = report["keyspace_hits"].as_f64().unwrap_or_default();
        let requests = hits + report["keyspace_misses"].as_f64().unwrap_or_default();
        if requests > 0.0 {
            report["hit_pct"] = json!(100.0 * hits / requests);
        }
        Ok(report)
    })
    .await
}

#[derive(Serialize)]
pub(crate) struct Keyspace {
    db: u16,
    keys: u64,
    expires: u64,
    average_ttl_ms: Option<i64>,
}

pub(crate) async fn inventory(p: &ProfileCreds) -> Result<Vec<Keyspace>> {
    bounded(async {
        let info = Wire::open(p, 0)
            .await?
            .command(&["INFO", "keyspace"])
            .await?
            .text()?;
        let mut result = Vec::new();
        for line in info.lines() {
            let Some((index, fields)) = line.strip_prefix("db").and_then(|s| s.split_once(':'))
            else {
                continue;
            };
            let Ok(db) = index.parse() else {
                continue;
            };
            let metric = |key: &str| {
                fields
                    .split(',')
                    .filter_map(|s| s.split_once('='))
                    .find_map(|(name, v)| (name == key).then_some(v))
            };
            let keys = metric("keys").context("missing Redis key count")?.parse()?;
            let expires = metric("expires")
                .context("missing Redis expiry count")?
                .parse()?;
            let average_ttl_ms = metric("avg_ttl")
                .and_then(|value| value.parse().ok())
                .filter(|v| *v > 0);
            result.push(Keyspace {
                db,
                keys,
                expires,
                average_ttl_ms,
            });
        }
        result.sort_unstable_by_key(|row| row.db);
        Ok(result)
    })
    .await
}

/// Exclude slow-command arguments, which can contain session data and values.
pub(crate) async fn slow_log(p: &ProfileCreds) -> Result<String> {
    bounded(async {
        let entries = Wire::open(p, 0)
            .await?
            .command(&["SLOWLOG", "GET", "25"])
            .await?
            .array()?;
        let mut lines = Vec::new();
        for entry in entries {
            let mut fields = entry.array()?.into_iter();
            let id = fields.next().context("missing Redis log ID")?.number()?;
            let time = fields.next().context("missing Redis log time")?.number()?;
            let duration = fields
                .next()
                .context("missing Redis log duration")?
                .number()?;
            let command = fields
                .next()
                .context("missing Redis command")?
                .array()?
                .into_iter()
                .next()
                .context("empty Redis command")?
                .text()?;
            let at = jiff::Timestamp::from_second(time)?;
            lines.push(format!("#{id}  {at}  {duration} µs  {command}"));
        }
        Ok(lines.join("\n"))
    })
    .await
}

#[derive(Deserialize)]
pub(crate) struct Scan {
    #[serde(default)]
    kind: String,
    cursor: String,
    pattern: String,
}
#[derive(Serialize)]
pub(crate) struct Page {
    cursor: String,
    databases: Option<i64>,
    total: Option<i64>,
    server_id: Option<String>,
    skipped: usize,
    keys: Vec<Row>,
}
#[derive(Serialize)]
struct Row {
    key: String,
    kind: String,
    ttl_ms: i64,
    bytes: Option<i64>,
}

fn key_ok(key: &str) -> bool {
    key.len() <= 4096 && !key.chars().any(char::is_control)
}

// The selected endpoint can restart or fail over between preview and confirmation.
// Without a single-server identity the browser stays usable, but cannot clear a DB.
fn server_identity(reply: Reply) -> Result<Option<String>> {
    let Ok(info) = reply.text() else {
        return Ok(None);
    };
    let mode = info
        .lines()
        .find_map(|line| line.strip_prefix("redis_mode:"));
    ensure!(
        !matches!(mode, Some("cluster" | "sentinel")),
        "Select a non-clustered Redis server for key management"
    );
    if mode.is_none() {
        return Ok(None);
    }
    Ok(info
        .lines()
        .find_map(|line| line.strip_prefix("run_id:"))
        .filter(|id| !id.is_empty() && id.len() <= 128)
        .map(str::to_owned))
}

async fn selected(p: &ProfileCreds, db: u16, expected: Option<&str>) -> Result<Wire> {
    let mut wire = Wire::open(p, db).await?;
    wire.queue(&["INFO", "server"])?;
    let current = server_identity(wire.reply().await?)?;
    ensure!(
        current.as_deref() == expected,
        "Redis server changed, refresh before continuing"
    );
    Ok(wire)
}

pub(crate) async fn scan(p: &ProfileCreds, db: u16, request: Scan) -> Result<Page> {
    let mut cursor = request
        .cursor
        .parse::<u64>()
        .context("invalid scan cursor")?;
    ensure!(request.pattern.len() <= 512, "Redis filter too long");
    ensure!(
        matches!(
            request.kind.as_str(),
            "" | "string" | "hash" | "set" | "zset" | "list" | "stream"
        ),
        "unknown type"
    );
    let pattern = if request.pattern.is_empty() {
        "*".to_owned()
    } else if request.pattern.contains(['*', '?', '[']) {
        request.pattern
    } else {
        format!("*{}*", request.pattern)
    };
    let mut wire = Wire::open(p, db).await?;
    // Managed services often disable CONFIG and MEMORY. Key navigation only
    // needs SCAN, TYPE and PTTL. Missing totals remain unknown.
    wire.queue(&["CONFIG", "GET", "databases"])?;
    wire.queue(&["DBSIZE"])?;
    wire.queue(&["INFO", "server"])?;
    let databases = wire
        .reply()
        .await?
        .array()
        .ok()
        .and_then(|mut items| items.pop())
        .and_then(|r| r.text().ok())
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|n| *n > 0);
    let total = wire.reply().await?.number().ok();
    let server_id = server_identity(wire.reply().await?)?;
    let mut names = Vec::new();
    let mut seen = HashSet::new();
    let mut skipped = 0;
    // COUNT is a hint. Consume complete replies, including empty pages with
    // non-zero cursors. Bound work even when the filter is very sparse.
    for _ in 0..12 {
        let mut result = wire
            .command(&[
                "SCAN",
                &cursor.to_string(),
                "MATCH",
                &pattern,
                "COUNT",
                "48",
            ])
            .await?
            .array()?
            .into_iter();
        cursor = result
            .next()
            .context("missing scan cursor")?
            .text()?
            .parse()?;
        let batch = result.next().context("missing scan keys")?.array()?;
        for field in batch {
            match field.text() {
                Ok(key) if key_ok(&key) => {
                    if seen.insert(key.clone()) {
                        names.push(key);
                    }
                }
                _ => skipped += 1,
            }
        }
        if cursor == 0 || names.len() >= 32 {
            break;
        }
    }
    ensure!(names.len() <= 1024, "too many Redis keys in one page");
    for key in &names {
        wire.queue(&["TYPE", key])?;
        wire.queue(&["PTTL", key])?;
        wire.queue(&["MEMORY", "USAGE", key])?;
    }
    let mut keys = Vec::with_capacity(names.len());
    for key in names {
        let kind = wire.reply().await?.text()?;
        let ttl_ms = wire.reply().await?.number()?;
        let bytes = wire.reply().await?.number().ok();
        if kind != "none" && ttl_ms != -2 && (request.kind.is_empty() || request.kind == kind) {
            keys.push(Row {
                key,
                kind,
                ttl_ms,
                bytes,
            });
        }
    }
    Ok(Page {
        cursor: cursor.to_string(),
        databases,
        total,
        server_id,
        skipped,
        keys,
    })
}

pub(crate) use values::read;
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Change {
    Create {
        key: String,
        kind: String,
        value: String,
        ttl: u32,
    },
    Update {
        key: String,
        kind: String,
        value: String,
        revision: String,
    },
    Rename {
        key: String,
        kind: String,
        name: String,
    },
    Expire {
        key: String,
        kind: String,
        ttl: u32,
    },
    Delete {
        key: String,
        kind: String,
    },
    Clear {
        confirmation: String,
        total: i64,
    },
}

impl Change {
    pub(crate) fn audit_action(&self) -> &'static str {
        match self {
            Self::Create { .. } => "redis.create",
            Self::Update { .. } => "redis.update",
            Self::Rename { .. } => "redis.rename",
            Self::Expire { .. } => "redis.expire",
            Self::Delete { .. } => "redis.delete",
            Self::Clear { .. } => "redis.clear",
        }
    }
}

async fn commit(wire: &mut Wire, command: &[&str]) -> Result<Reply> {
    // If ACL denies MULTI, sending a pipelined write would run it outside
    // the watched transaction. Confirm each transition before continuing.
    wire.command(&["MULTI"]).await?.ok()?;
    ensure!(
        wire.command(command).await?.text()? == "QUEUED",
        "Redis command was not queued"
    );
    let result = wire.command(&["EXEC"]).await?;
    ensure!(
        !matches!(result, Reply::Nil),
        "Redis key changed, reload before saving"
    );
    result
        .array()?
        .pop()
        .context("missing Redis transaction result")?
        .checked()
}

// Check and clear in a single server-side operation with no writes in between.
// A key count is a guard against stale previews, not a snapshot of the contents.
const CLEAR_DB: &str = r#"
if redis.call('DBSIZE') ~= tonumber(ARGV[1]) then return 0 end
redis.call('FLUSHDB', 'ASYNC')
return 1
"#;

pub(crate) async fn change(
    p: &ProfileCreds,
    profile: &str,
    db: u16,
    server_id: Option<&str>,
    change: Change,
) -> Result<()> {
    let mut wire = selected(p, db, server_id).await?;
    let (key, kind) = match &change {
        Change::Clear {
            confirmation,
            total,
        } => {
            ensure!(
                server_id.is_some() && confirmation == &format!("{profile}/DB{db}") && *total > 0,
                "confirm the selected Redis database"
            );
            ensure!(
                wire.command(&["EVAL", CLEAR_DB, "0", &total.to_string()])
                    .await?
                    .number()?
                    == 1,
                "Redis database size changed, refresh before clearing"
            );
            return Ok(());
        }
        Change::Create { key, kind, .. }
        | Change::Update { key, kind, .. }
        | Change::Expire { key, kind, .. }
        | Change::Rename { key, kind, .. }
        | Change::Delete { key, kind } => (key.as_str(), kind.as_str()),
    };
    ensure!(key_ok(key), "unsupported Redis key");
    wire.command(&["WATCH", key]).await?.ok()?;
    let actual = wire.command(&["TYPE", key]).await?.text()?;
    if matches!(&change, Change::Create { .. }) {
        ensure!(
            !key.is_empty() && actual == "none",
            "Redis key exists or name is empty"
        );
    } else {
        ensure!(
            actual != "none" && actual == kind,
            "Redis key expired or changed type"
        );
    }
    match &change {
        Change::Create { value, ttl, .. } => {
            values::save(&mut wire, key, kind, value, Some(*ttl)).await?
        }
        Change::Update {
            value, revision, ..
        } => {
            let current = values::fetch(&mut wire, key, kind).await?;
            ensure!(
                current.revision.as_ref() == Some(revision),
                "Redis value changed or is read-only, reload before saving"
            );
            values::save(&mut wire, key, kind, value, None).await?;
        }
        Change::Expire { ttl: 0, .. } => {
            commit(&mut wire, &["PERSIST", key]).await?.number()?;
        }
        Change::Expire { ttl, .. } => ensure!(
            commit(&mut wire, &["EXPIRE", key, &ttl.to_string()])
                .await?
                .number()?
                == 1,
            "Redis key expired"
        ),
        Change::Rename { name, .. } => {
            ensure!(
                key_ok(name) && !name.is_empty() && name != key,
                "invalid new key name"
            );
            ensure!(
                commit(&mut wire, &["RENAMENX", key, name])
                    .await?
                    .number()?
                    == 1,
                "Redis destination already exists"
            );
        }
        Change::Delete { .. } => ensure!(
            commit(&mut wire, &["UNLINK", key]).await?.number()? == 1,
            "Redis key expired"
        ),
        Change::Clear { .. } => unreachable!(),
    }
    Ok(())
}
