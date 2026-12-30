//! Capture stable object identities, independent of changing row/byte counts.
use crate::databases::{bindings::Bindings, creation::Existing, diagnostics::Source};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Serialize)]
pub(super) struct Inventory {
    pub settings: Existing,
    pub objects: BTreeSet<(String, String, String)>,
}

impl Inventory {
    pub async fn counts(&self, source: &Source, name: &str) -> Result<Vec<u64>> {
        let tables: Vec<_> = self
            .objects
            .iter()
            .filter(|(_, _, kind)| matches!(kind.as_str(), "BASE TABLE" | "r"))
            .cloned()
            .collect();
        let mut counts = Vec::with_capacity(tables.len());
        for batch in tables.chunks(16) {
            counts.extend(source.table_counts(name, batch).await?);
        }
        Ok(counts)
    }

    pub async fn load(source: &Source, name: &str) -> Result<Self> {
        let settings = source
            .database_settings(name)
            .await?
            .context("database is missing or inaccessible")?;
        let mysql = source.engine() == "mysql";
        let (restrictions, objects) = if mysql {
            (
            "SELECT HEX(CAST((
                 (SELECT COUNT(*) FROM information_schema.tables WHERE HEX(TABLE_SCHEMA)=HEX(DATABASE())
                     AND (TABLE_TYPE<>'BASE TABLE' OR COALESCE(ENGINE,'')<>'InnoDB'))
                +(SELECT COUNT(*) FROM information_schema.triggers WHERE HEX(TRIGGER_SCHEMA)=HEX(DATABASE()))
                +(SELECT COUNT(*) FROM information_schema.routines WHERE HEX(ROUTINE_SCHEMA)=HEX(DATABASE()))
                +(SELECT COUNT(*) FROM information_schema.events WHERE HEX(EVENT_SCHEMA)=HEX(DATABASE()))
                +(SELECT COUNT(*) FROM information_schema.key_column_usage WHERE HEX(TABLE_SCHEMA)=HEX(DATABASE())
                    AND REFERENCED_TABLE_SCHEMA IS NOT NULL AND HEX(REFERENCED_TABLE_SCHEMA)<>HEX(DATABASE()))
            ) AS CHAR))",
            "SELECT HEX(JSON_ARRAY('',TABLE_NAME,TABLE_TYPE)) FROM information_schema.tables
             WHERE HEX(TABLE_SCHEMA)=HEX(DATABASE()) LIMIT 10001"
            )
        } else {
            (
                "SELECT (SELECT count(*) FROM pg_foreign_table)
               + (SELECT count(*) FROM pg_publication) + (SELECT count(subdbid) FROM pg_subscription WHERE subdbid=(SELECT oid FROM pg_database WHERE datname=current_database()))
               + (SELECT count(*) FROM pg_user_mappings)",
                "SELECT json_build_array(n.nspname,c.relname,c.relkind::text)
             FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
             WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
               AND c.relkind IN ('r','p','S','m','v') LIMIT 10001",
            )
        };
        let blocked = source.rows::<u64>(Some(name), restrictions).await?;
        if mysql {
            ensure!(
                blocked == [0],
                "copy requires InnoDB tables without views, triggers, routines, events or external foreign keys"
            );
        } else {
            ensure!(
                blocked == [0],
                "use a managed migration for PostgreSQL foreign tables, user mappings or replication objects"
            );
        }
        let rows = source
            .rows::<(String, String, String)>(Some(name), objects)
            .await?;
        ensure!(
            rows.len() <= 10000,
            "database has more than 10000 relations"
        );
        Ok(Self {
            settings,
            objects: rows.into_iter().collect(),
        })
    }
}

pub(super) async fn destination(state: &AppState, source: &Source, name: &str) -> Result<Value> {
    ensure!(
        source.database_settings(name).await?.is_none(),
        "destination database already exists"
    );
    let (host, port) = source.maintenance_endpoint().await?;
    Bindings::for_endpoint(&state.db, source.engine(), host, port, name)?.ensure_unused()?;
    source.creation_server().await
}
