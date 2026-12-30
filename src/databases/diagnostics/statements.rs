//! Cumulative statement statistics and recorded slow events are different data sources.
use super::{Order, Source};
use crate::databases::{client, validate_sql_ident};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::process::Command;

#[derive(Deserialize, Serialize)]
struct Statement {
    db: Option<String>,
    fingerprint: String,
    operation: Option<String>,
    calls: u64,
    total_ms: f64,
    mean_ms: f64,
    max_ms: f64,
}

#[derive(Deserialize, Serialize)]
struct Settings {
    threshold_ms: f64,
    enabled: u8,
    output: Option<String>,
    schema: Option<String>,
    #[serde(skip_serializing)]
    stats: Option<u8>,
}

#[derive(Deserialize, Serialize)]
struct SlowEvent {
    started: Option<i64>,
    duration_ms: f64,
    lock_ms: f64,
    examined: u64,
    sent: u64,
}

impl Source {
    async fn settings(&self) -> Result<Settings> {
        let sql = if self.engine() == "mysql" {
            "SELECT HEX(JSON_OBJECT(
               'threshold_ms',@@GLOBAL.long_query_time*1000,
               'enabled',IF(@@GLOBAL.slow_query_log,1,0),
               'stats',IF(@@GLOBAL.performance_schema,1,0),'output',@@GLOBAL.log_output))"
        } else {
            "SELECT json_build_object(
               'threshold_ms',setting::bigint,'enabled',(setting::bigint>=0)::int,
               'schema',(SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
                         WHERE e.extname='pg_stat_statements'))
             FROM pg_settings WHERE name='log_min_duration_statement'"
        };
        self.rows(None, sql)
            .await?
            .pop()
            .context("SQL settings unavailable")
    }

    pub(super) async fn statements(&self, order: Order) -> Result<Value> {
        let settings = self.settings().await?;
        if settings.stats == Some(0) {
            return Ok(json!({"settings":settings,"rows":[],"unavailable":"stats"}));
        }
        let sort = match order {
            Order::Mean => "mean_ms",
            Order::Max => "max_ms",
            Order::Total => "total_ms",
            Order::Calls => "calls",
        };
        let sql = if self.engine() == "mysql" {
            format!("SELECT HEX(JSON_OBJECT('db',db,'fingerprint',fingerprint,'operation',op,
                 'calls',calls,'total_ms',total_ms,'mean_ms',mean_ms,'max_ms',max_ms))
              FROM (SELECT SCHEMA_NAME AS db,DIGEST AS fingerprint,
                CASE WHEN DIGEST_TEXT REGEXP '^(SELECT|UPDATE|DELETE|INSERT|REPLACE) ' THEN LEFT(DIGEST_TEXT,300) END AS op,
                COUNT_STAR AS calls,SUM_TIMER_WAIT/1000000000 AS total_ms,
                AVG_TIMER_WAIT/1000000000 AS mean_ms, MAX_TIMER_WAIT/1000000000 AS max_ms
              FROM performance_schema.events_statements_summary_by_digest
              WHERE DIGEST IS NOT NULL AND COUNT_STAR>0) AS stats
              ORDER BY {sort} DESC,fingerprint,db LIMIT 50")
        } else {
            let Some(schema) = &settings.schema else {
                return Ok(json!({"settings":settings,"rows":[],"unavailable":"extension"}));
            };
            let schema = validate_sql_ident(schema)?;
            // PostgreSQL may keep literals in utility commands. Only export an operation
            // class and the query ID, never the original query string.
            format!(
                r#"SELECT row_to_json(t) FROM (
               SELECT d.datname AS db,s.queryid::text AS fingerprint,
                 min(substring(upper(left(ltrim(s.query),32)) FROM '^(SELECT|UPDATE|DELETE|INSERT|WITH|MERGE|COPY|CALL|EXECUTE|EXPLAIN|CREATE|ALTER|DROP|SET|SHOW|BEGIN|COMMIT)(?:[[:space:]]|$)')) AS operation,
                 sum(s.calls) AS calls,sum(s.total_exec_time) AS total_ms,
                 sum(s.total_exec_time)/sum(s.calls)::double precision AS mean_ms,max(s.max_exec_time) AS max_ms
               FROM "{schema}".pg_stat_statements s LEFT JOIN pg_database d ON d.oid=s.dbid
               WHERE s.calls>0 AND s.queryid IS NOT NULL
               GROUP BY s.dbid,d.datname,s.queryid
               ORDER BY {sort} DESC,s.queryid,s.dbid LIMIT 50) t"#
            )
        };
        let rows = self.rows::<Statement>(None, &sql).await;
        match rows {
            Ok(rows) => Ok(json!({"settings":settings,"rows":rows})),
            Err(e) => Ok(json!({"settings":settings,"rows":[],"error":e.to_string()})),
        }
    }

    pub(super) async fn slow_log(&self) -> Result<Value> {
        ensure!(self.engine() == "mysql", "select a MySQL connection");
        let settings = self.settings().await?;
        let outputs = settings.output.as_deref().unwrap_or_default();
        let has = |mode: &str| outputs.split(',').any(|s| s.trim() == mode);
        if has("FILE") && matches!(self, Self::Installed { .. }) {
            let cmd = Command::from(self.recipe_command("inventory_slow_log", None)?);
            let raw = client::execute(cmd, "mysql", None, Duration::from_secs(10)).await?;
            let rows = raw
                .lines()
                .rev()
                .take(50)
                .map(serde_json::from_str)
                .collect::<Result<Vec<SlowEvent>, _>>()?;
            return Ok(json!({"settings":settings,"rows":rows,"source":"file"}));
        }
        if !has("TABLE") {
            return Ok(json!({"settings":settings,"rows":[],"unavailable":"table"}));
        }
        let rows = self
            .rows::<SlowEvent>(
                None,
                "SELECT /*+ MAX_EXECUTION_TIME(8000) */ HEX(JSON_OBJECT(
             'started',FLOOR(UNIX_TIMESTAMP(start_time)),
             'duration_ms',TIME_TO_SEC(query_time)*1000,'lock_ms',TIME_TO_SEC(lock_time)*1000,
             'examined',rows_examined,'sent',rows_sent))
             FROM mysql.slow_log ORDER BY start_time DESC LIMIT 50",
            )
            .await?;
        Ok(json!({"settings":settings,"rows":rows,"source":"table"}))
    }
}
