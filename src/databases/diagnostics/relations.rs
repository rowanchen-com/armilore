//! Relations, maintenance eligibility and statistics share one server-side page.
use super::{Filter, PAGE_SIZE, PageRow, Source, maintenance::Operation, report};
use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Sort {
    #[default]
    Size,
    Name,
    Rows,
    Indexes,
    Dead,
    DeadRate,
    LastVacuum,
    LastAnalyze,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Relation {
    pub name: String,
    pub namespace: String,
    pub engine: String,
    pub revision: Option<String>,
    #[serde(skip_serializing)]
    pub repack: Option<bool>,
    collation: Option<String>,
    estimated: Option<u64>,
    bytes: u64,
    indexes: u64,
    dead: Option<u64>,
    last_vacuum: Option<i64>,
    last_analyze: Option<i64>,
    #[serde(skip_deserializing)]
    operations: Vec<Operation>,
}

// Use the same expressions when running a maintenance task. Missing creation
// metadata and non-base objects may be inspected, but cannot be submitted.
pub(super) const MYSQL_REV: &str = "CASE WHEN TABLE_TYPE='BASE TABLE' AND CREATE_TIME IS NOT NULL
 THEN CONCAT_WS(':',@@server_id,HEX(TABLE_SCHEMA),HEX(TABLE_NAME),HEX(ENGINE),
 DATE_FORMAT(CREATE_TIME,'%Y%m%d%H%i%s')) END";
pub(super) const PG_REV: &str = "concat_ws(':',c.oid,c.relfilenode,c.relowner,c.relnamespace)";
pub(super) const PG_FROM: &str = "pg_stat_user_tables s JOIN pg_class c ON c.oid=s.relid";
pub(super) const PG_REPACK: &str = "c.relkind='r'
 AND current_setting('armilore.repack', true)='on'
 AND EXISTS(SELECT FROM pg_extension WHERE extname='pg_repack')
 AND EXISTS(SELECT FROM pg_index i WHERE i.indrelid=s.relid AND i.indisprimary AND i.indisvalid)";
pub(super) const PG_USER: &str =
    "c.relkind IN ('r','m') AND c.relpersistence<>'t' AND s.schemaname !~ '^pg_'";

impl Source {
    pub(super) async fn tables(
        &self,
        database: &str,
        f: &Filter,
        sort: Sort,
        ascending: bool,
    ) -> Result<Value> {
        let offset = f.offset;
        let direction = if ascending { "ASC" } else { "DESC" };
        let sql = if self.engine() == "mysql" {
            let order = match sort {
                Sort::Name => "TABLE_NAME",
                Sort::Rows => "TABLE_ROWS",
                Sort::Size => "COALESCE(DATA_LENGTH,0)+COALESCE(INDEX_LENGTH,0)",
                Sort::Indexes => "INDEX_LENGTH",
                _ => bail!("unsupported table sort"),
            };
            let search = f.predicate(true, "TABLE_NAME");
            format!("SELECT HEX(JSON_OBJECT(
                'namespace',TABLE_SCHEMA,'name',TABLE_NAME,'engine',COALESCE(ENGINE,TABLE_TYPE),
                'revision',{MYSQL_REV},'collation',TABLE_COLLATION,
                'estimated',TABLE_ROWS,'bytes',COALESCE(DATA_LENGTH,0)+COALESCE(INDEX_LENGTH,0),
                'indexes',COALESCE(INDEX_LENGTH,0),'matches',COUNT(*) OVER(),
                'summary',CAST(SUM(COALESCE(DATA_LENGTH,0)+COALESCE(INDEX_LENGTH,0)) OVER() AS UNSIGNED)))
              FROM information_schema.tables
              WHERE CAST(TABLE_SCHEMA AS BINARY)=CAST(DATABASE() AS BINARY) AND {search}
              ORDER BY {order} {direction},CAST(TABLE_NAME AS BINARY)
              LIMIT {PAGE_SIZE} OFFSET {offset}")
        } else {
            let order = match sort {
                Sort::Name => "name",
                Sort::Rows => "estimated",
                Sort::Size => "bytes",
                Sort::Indexes => "indexes",
                Sort::Dead => "dead",
                Sort::DeadRate => "dead::numeric/greatest(dead+estimated,1)",
                Sort::LastVacuum => "last_vacuum",
                Sort::LastAnalyze => "last_analyze",
            };
            let nulls = if ascending && matches!(sort, Sort::LastVacuum | Sort::LastAnalyze) {
                "FIRST"
            } else {
                "LAST"
            };
            let search = f.predicate(false, "s.schemaname,s.relname");
            format!("WITH relations AS (
                SELECT s.schemaname AS namespace,s.relname AS name,
                  CASE c.relkind WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'TABLE' END AS engine,
                  CASE WHEN NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent=c.oid)
                    THEN {PG_REV} END AS revision,({PG_REPACK}) AS repack,
                  s.n_live_tup AS estimated,s.n_dead_tup AS dead,
                  floor(extract(epoch FROM greatest(s.last_vacuum,s.last_autovacuum)))::bigint AS last_vacuum,
                  floor(extract(epoch FROM greatest(s.last_analyze,s.last_autoanalyze)))::bigint AS last_analyze,
                  pg_total_relation_size(s.relid) AS bytes,pg_indexes_size(s.relid) AS indexes
                FROM {PG_FROM} WHERE {PG_USER} AND {search}
              ) SELECT row_to_json(t) FROM (
                SELECT *,COUNT(*) OVER() AS matches,SUM(bytes) OVER() AS summary
                FROM relations WHERE bytes IS NOT NULL AND indexes IS NOT NULL
                ORDER BY {order} {direction} NULLS {nulls},namespace,name LIMIT {PAGE_SIZE} OFFSET {offset}
              ) t")
        };
        let mut rows = self.rows::<PageRow<Relation>>(Some(database), &sql).await?;
        for row in &mut rows {
            row.row.operations = Operation::available(self, &row.row);
        }
        Ok(report(rows))
    }
}
