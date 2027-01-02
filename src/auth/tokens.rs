//! Token policy is enforced on every request, including long-lived clients.
use crate::{auth::sha256_hex, db::Database, ops::ip::IpRange};
use anyhow::{Result, ensure};
use axum::http::{HeaderMap, header};
use jiff::Timestamp;
use rusqlite::params;
use std::{collections::BTreeSet, net::IpAddr};

/// Store one normalized address or CIDR per line. Never broaden an invalid
/// non-empty input into an empty (unrestricted) list.
pub(crate) fn normalize_sources(entries: &[String]) -> Result<String> {
    let mut networks = BTreeSet::new();
    for entry in entries {
        let range = entry.trim().parse::<IpRange>()?;
        ensure!(range.address == range.network(), "CIDR has host bits");
        networks.insert(range.to_string());
    }
    Ok(networks.into_iter().collect::<Vec<_>>().join("\n"))
}

pub(crate) fn permitted(sources: &str, peer: &str) -> bool {
    if sources.is_empty() {
        return true;
    }
    let Ok(ip) = peer.parse::<IpAddr>() else {
        return false;
    };
    sources.lines().any(|s| {
        s.parse::<IpRange>()
            .is_ok_and(|range| range.contains(ip) || range.contains(ip.to_canonical()))
    })
}

pub(crate) fn lookup(
    db: &Database,
    headers: &HeaderMap,
    allowed: &[&str],
) -> Result<Option<(String, String)>> {
    let Some((scheme, token)) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split_once(' '))
    else {
        return Ok(None);
    };
    let token = token.trim();
    if !scheme.eq_ignore_ascii_case("Bearer") || token.is_empty() {
        return Ok(None);
    }
    // pin_client_ip replaces this header with the TCP peer before extraction.
    let peer = headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let hash = sha256_hex(token);
    db.with_conn(|c| {
        let now = Timestamp::now().as_second();
        let mut stmt = c.prepare_cached(
            "SELECT t.id,t.scope,t.name,t.allowed_ips,t.last_used_at,t.last_used_ip
             FROM api_tokens t WHERE t.token_hash=?1 AND t.enabled=1
               AND (t.expires_at=0 OR t.expires_at>?2)
               AND EXISTS (SELECT 1 FROM users WHERE id=t.member_id AND enabled=1 AND role='admin')",
        )?;
        let mut rows = stmt.query(params![hash, now])?;
        let Some(r) = rows.next()? else {
            return Ok(None);
        };
        let scope: String = r.get(1)?;
        if !allowed.contains(&scope.as_str()) || !permitted(&r.get::<_, String>(3)?, peer) {
            return Ok(None);
        }
        // Scrapes and polling often repeat within seconds. Coalesce writes
        // from a single source, while recording an address change immediately.
        let last: Option<i64> = r.get(4)?;
        if last.is_none_or(|t| t > now || t <= now - 60) || r.get::<_, String>(5)? != peer {
            c.execute(
                "UPDATE api_tokens SET last_used_at=?1,last_used_ip=?2 WHERE id=?3",
                params![now, peer, r.get::<_, i64>(0)?],
            )?;
        }
        Ok(Some((scope, r.get(2)?)))
    })
}
