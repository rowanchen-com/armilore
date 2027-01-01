//! A bounded inventory for instance dumps. A successful client exit and a valid
//! archive checksum alone do not establish that every object was imported.
use crate::databases::diagnostics::Source;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Conflict {
    Version,
    CaseMode,
    Defaults,
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct Inventory {
    pub version: String,
    case_mode: Option<u64>,
    major: Option<u64>,
    pub objects: Objects,
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct Objects {
    tables: u64,
    views: u64,
    sequences: u64,
    routines: u64,
    triggers: u64,
    events: u64,
}

impl Inventory {
    pub async fn capture(source: &Source, database: &str) -> Result<Self> {
        // Only catalog aggregates cross the client pipe, even for a very large schema.
        // Do not compare row counts: applications can write during an online dump.
        let query = if source.engine() == "mysql" {
            "SELECT HEX(JSON_OBJECT('version',VERSION(),'case_mode',CAST(@@lower_case_table_names AS UNSIGNED),
                'objects',JSON_OBJECT(
                    'tables',COUNT(CASE WHEN TABLE_TYPE='BASE TABLE' THEN 1 END),
                    'views',COUNT(CASE WHEN TABLE_TYPE='VIEW' THEN 1 END),
                    'sequences',COUNT(CASE WHEN TABLE_TYPE='SEQUENCE' THEN 1 END),
                    'routines',(SELECT COUNT(*) FROM information_schema.routines WHERE HEX(routine_schema)=HEX(DATABASE())),
                    'triggers',(SELECT COUNT(*) FROM information_schema.triggers WHERE HEX(trigger_schema)=HEX(DATABASE())),
                    'events',(SELECT COUNT(*) FROM information_schema.events WHERE HEX(event_schema)=HEX(DATABASE())))))
             FROM information_schema.tables WHERE HEX(table_schema)=HEX(DATABASE())"
        } else {
            // Extension members are installed by CREATE EXTENSION and can vary
            // between server releases. Compare only the application's own objects.
            "WITH namespaces AS (
                SELECT oid FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname<>'information_schema'
             ), members AS (
                SELECT classid,objid FROM pg_depend WHERE deptype='e' AND refclassid='pg_extension'::regclass
             ), relations AS (
                SELECT c.oid,c.relkind FROM pg_class c JOIN namespaces n ON n.oid=c.relnamespace
                WHERE c.relkind IN ('r','p','f','v','m','S')
                  AND NOT EXISTS(SELECT 1 FROM members WHERE classid='pg_class'::regclass AND objid=c.oid)
             )
             SELECT json_build_object('version',current_setting('server_version'),
                'major',current_setting('server_version_num')::integer/10000,
                'objects',json_build_object(
                    'tables',COUNT(*) FILTER(WHERE relkind IN ('r','p','f')),
                    'views',COUNT(*) FILTER(WHERE relkind IN ('v','m')),
                    'sequences',COUNT(*) FILTER(WHERE relkind='S'),
                    'routines',(SELECT COUNT(*) FROM pg_proc p JOIN namespaces n ON n.oid=p.pronamespace
                        WHERE NOT EXISTS(SELECT 1 FROM members WHERE classid='pg_proc'::regclass AND objid=p.oid)),
                    'triggers',(SELECT COUNT(*) FROM pg_trigger t JOIN relations r ON r.oid=t.tgrelid
                        WHERE NOT t.tgisinternal AND NOT EXISTS(
                          SELECT 1 FROM members WHERE classid='pg_trigger'::regclass AND objid=t.oid)),
                    'events',(SELECT COUNT(*) FROM pg_event_trigger e WHERE NOT EXISTS(
                          SELECT 1 FROM members WHERE classid='pg_event_trigger'::regclass AND objid=e.oid))))
             FROM relations"
        };
        let row = source
            .rows::<Self>(Some(database), query)
            .await?
            .pop()
            .context("could not inspect backup object counts")?;
        ensure!(
            if source.engine() == "mysql" {
                row.case_mode.is_some()
            } else {
                row.major.is_some()
            },
            "database server identity missing"
        );
        Ok(row)
    }

    pub fn conflict(&self, engine: &str, server: &Value) -> Option<Conflict> {
        if engine == "mysql" {
            return (self.case_mode.is_none() || self.case_mode != server["case_mode"].as_u64())
                .then_some(Conflict::CaseMode);
        }
        self.major
            .zip(server["major"].as_u64())
            .is_none_or(|(from, to)| to < from)
            .then_some(Conflict::Version)
    }

    pub fn verify(&self, restored: &Self) -> Result<()> {
        let expected = &self.objects;
        let actual = &restored.objects;
        for (kind, before, after) in [
            ("tables", expected.tables, actual.tables),
            ("views", expected.views, actual.views),
            ("sequences", expected.sequences, actual.sequences),
            ("routines", expected.routines, actual.routines),
            ("triggers", expected.triggers, actual.triggers),
            ("events", expected.events, actual.events),
        ] {
            ensure!(
                before == after,
                "restored {kind} count differs (expected {before}, found {after}); inspect the retained database"
            );
        }
        Ok(())
    }
}
