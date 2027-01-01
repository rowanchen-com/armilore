//! Resolve dependencies by SQL endpoint. Several saved profiles can name
//! the same server, including one installed by the local application store.
use super::Connection;
use crate::{catalog::ContainerAdvancedConfig, db::Database};
use anyhow::{Result, ensure};
use std::{collections::BTreeSet, net::IpAddr};

fn canonical_host(host: &str) -> String {
    let host = host.trim_end_matches('.');
    match host.parse::<std::net::IpAddr>().map(|ip| ip.to_canonical()) {
        Ok(ip) if ip.is_loopback() => "localhost".into(),
        Ok(ip) => ip.to_string(),
        Err(_) => host.to_ascii_lowercase(),
    }
}

pub(crate) fn loopback(host: &str) -> bool {
    canonical_host(host) == "localhost"
}

pub(super) fn same_server(a: &str, b: &str) -> bool {
    canonical_host(a) == canonical_host(b)
}

// A long table operation must not hold the global database lock. Serialize
// it with destructive operations on the same endpoint, including local aliases.
pub(crate) fn exclusive(host: &str, port: i64) -> Result<tokio::sync::OwnedMutexGuard<()>> {
    let server = canonical_host(host);
    crate::ops::try_lock_resource(&format!("sql-endpoint:{server}:{port}")).ok_or_else(|| {
        anyhow::anyhow!("database server is busy with another maintenance operation")
    })
}

// Match the effective Docker bind, including an explicit IPv6 interface.
pub(super) fn instance_bind(advanced: &ContainerAdvancedConfig) -> Result<IpAddr> {
    let address = advanced.specify_ip.trim();
    if !advanced.allow_port {
        return Ok(IpAddr::V4(std::net::Ipv4Addr::LOCALHOST));
    }
    if address.is_empty() {
        return Ok(IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED));
    }
    Ok(address.parse()?)
}

// A host client needs a concrete address even when the bind is a wildcard.
pub(super) fn instance_host(advanced: &ContainerAdvancedConfig) -> Result<String> {
    Ok(match instance_bind(advanced)? {
        IpAddr::V4(ip) if ip.is_unspecified() => "127.0.0.1".to_owned(),
        IpAddr::V6(ip) if ip.is_unspecified() => "::1".to_owned(),
        ip => ip.to_string(),
    })
}

pub(crate) fn local_packages(db: &Database, conn: &Connection) -> Result<BTreeSet<String>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT package, advanced_json FROM app_installs
              WHERE deployment='container'
              AND CASE WHEN json_valid(params_json)
                  THEN CAST(json_extract(params_json,'$.port') AS INTEGER) END = ?1",
        )?;
        let mut rows = stmt.query([conn.port])?;
        let mut names = BTreeSet::new();
        while let Some(row) = rows.next()? {
            let advanced = serde_json::from_str(&row.get::<_, String>(1)?)?;
            if same_server(&instance_host(&advanced)?, &conn.host) {
                names.insert(row.get(0)?);
            }
        }
        Ok(names)
    })
}

#[derive(Default)]
pub(crate) struct Bindings {
    pub accounts: BTreeSet<String>,
    pub databases: BTreeSet<String>,
    pub sites: BTreeSet<String>,
    pub schedules: BTreeSet<String>,
}

impl Bindings {
    pub fn for_instance(db: &Database, conn: &Connection, id: i64) -> Result<Self> {
        Self::load(db, conn, None, Some(id))
    }

    pub fn for_database(db: &Database, conn: &Connection, name: &str) -> Result<Self> {
        Self::load(db, conn, Some(name), None)
    }

    pub(crate) fn for_instance_database(
        db: &Database,
        conn: &Connection,
        instance: i64,
        name: &str,
    ) -> Result<Self> {
        Self::load(db, conn, Some(name), Some(instance))
    }

    pub fn ensure_unused(&self) -> Result<()> {
        ensure!(
            self.sites.is_empty() && self.schedules.is_empty(),
            "database is linked to a website or scheduled backup"
        );
        Ok(())
    }

    fn load(
        db: &Database,
        conn: &Connection,
        target: Option<&str>,
        instance: Option<i64>,
    ) -> Result<Self> {
        const SQL: &str = "WITH refs(profile, db_name, kind, label) AS (
    SELECT json_extract(spec_json,'$.database.profile'),
           json_extract(spec_json,'$.database.name'), 'site', primary_domain
        FROM websites WHERE json_valid(spec_json)
    UNION ALL
    SELECT target,database_name,'schedule',name FROM schedules
        WHERE action='object_backup' AND backup_scope='database'
    UNION ALL
    SELECT json_extract(website_database,'$.profile'),json_extract(website_database,'$.name'),'schedule',name
        FROM schedules WHERE action='object_backup' AND backup_scope='website' AND website_database IS NOT NULL
    UNION ALL
    SELECT d.profile,coalesce(nullif(d.database_name,''),?3),'schedule',s.name FROM schedule_database_targets d
        JOIN schedules s ON s.id=d.schedule_id
 )
 SELECT p.engine,p.host,p.username,r.db_name,r.kind,r.label,NULL
 FROM database_profiles p LEFT JOIN refs r ON r.profile=p.name AND r.db_name<>''
 WHERE p.engine IN ('mysql','postgres') AND p.port=?1
 UNION ALL
 SELECT json_extract(s.instance_database,'$.source.engine'),NULL,NULL,
        CASE WHEN json_extract(s.instance_database,'$.all') THEN ?3 ELSE db.value END,'schedule',s.name,a.advanced_json
 FROM schedules s JOIN app_installs a ON a.id=json_extract(s.instance_database,'$.source.instance')
 LEFT JOIN json_each(s.instance_database,'$.names') db ON true
 WHERE s.action='object_backup' AND s.backup_scope='databases' AND s.target='instance'
   AND a.deployment='container' AND a.package=json_extract(s.instance_database,'$.source.package')
   AND a.installed_at=json_extract(s.instance_database,'$.source.installed_at')
   AND (a.id=?2 OR (?2 IS NULL AND CASE WHEN json_valid(a.params_json)
        THEN CAST(json_extract(a.params_json,'$.port') AS INTEGER) END=?1))";
        db.with_conn(|c| {
            let mut stmt = c.prepare(SQL)?;
            // Include dynamic "all databases" schedules when previewing a container
            // restore. They are not named dependencies that prevent database removal.
            let dynamic = instance.and(target);
            let mut rows = stmt.query(rusqlite::params![conn.port, instance, dynamic])?;
            let mut linked = Self::default();
            while let Some(row) = rows.next()? {
                let engine: String = row.get(0)?;
                let host = match row.get::<_, Option<String>>(1)? {
                    Some(host) => host,
                    None => instance_host(&serde_json::from_str(&row.get::<_, String>(6)?)?)?,
                };
                if conn.engine != engine || !same_server(&host, &conn.host) {
                    continue;
                }
                if let Some(account) = row.get::<_, Option<String>>(2)? {
                    linked.accounts.insert(account);
                }
                let Some(name) = row.get::<_, Option<String>>(3)? else {
                    continue;
                };
                if let Some(wanted) = target
                    && name != wanted
                    && !(engine == "mysql" && name.eq_ignore_ascii_case(wanted))
                {
                    continue;
                }
                linked.databases.insert(name);
                if row.get::<_, String>(4)? == "site" {
                    linked.sites.insert(row.get(5)?);
                } else {
                    linked.schedules.insert(row.get(5)?);
                }
            }
            Ok(linked)
        })
    }
}
