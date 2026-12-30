//! Each table runs independently. Identifiers come from a pinned inventory
//! row and are checked against the engine catalog in the execution session.
use super::{
    Source,
    relations::{MYSQL_REV, PG_FROM, PG_REPACK, PG_REV, PG_USER, Relation},
};
use crate::databases::{application_database, client, validate_database};
use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, time::Duration};
use tokio::process::Command;

pub(crate) fn interrupted(error: &anyhow::Error) -> bool {
    error.is::<client::Interrupted>()
        || error.is::<tokio::time::error::Elapsed>()
        || error.is::<std::io::Error>()
}

#[derive(Deserialize, Serialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Operation {
    Count,
    Analyze,
    Optimize,
    Repair,
    Vacuum,
    VacuumFull,
    Repack,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Selection {
    name: String,
    namespace: String,
    engine: String,
    revision: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Plan {
    pub database: String,
    pub operation: Operation,
    pub tables: Vec<Selection>,
    confirmation: String,
}

fn valid_identifier(name: &str, mysql: bool) -> bool {
    !name.is_empty()
        && name.trim() == name
        && (if mysql {
            name.chars().count() <= 64
        } else {
            name.len() <= 63
        })
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | ' ' | '.' | '$'))
}

impl Source {
    // Counts are independent of catalog estimates. ONLY prevents inherited
    // rows and partition leaves from being counted twice. Fail on row filters.
    pub(crate) async fn table_counts(
        &self,
        database: &str,
        tables: &[(String, String, String)],
    ) -> Result<Vec<u64>> {
        validate_database(self.engine(), database)?;
        ensure!(
            application_database(self.engine(), database)
                && !tables.is_empty()
                && tables.len() <= 16,
            "invalid row count batch"
        );
        let mysql = self.engine() == "mysql";
        let mut statements = Vec::with_capacity(tables.len());
        for (schema, table, kind) in tables {
            ensure!(
                valid_identifier(table, mysql),
                "unsupported table name for exact row counts"
            );
            let relation = if mysql {
                ensure!(
                    schema.is_empty() && kind == "BASE TABLE",
                    "expected an InnoDB table"
                );
                format!("`{database}`.`{table}`")
            } else {
                ensure!(
                    valid_identifier(schema, false) && kind == "r",
                    "expected a PostgreSQL table"
                );
                format!(r#"ONLY "{schema}"."{table}""#)
            };
            statements.push(format!("(SELECT count(*) FROM {relation})"));
        }
        let counts = statements.join(",");
        let sql = if mysql {
            format!("START TRANSACTION READ ONLY; SELECT {counts}; ROLLBACK;")
        } else {
            format!(
                "BEGIN READ ONLY; SET LOCAL search_path=pg_catalog; SET LOCAL row_security=off; SET LOCAL statement_timeout='5min'; SELECT {counts}; ROLLBACK;"
            )
        };
        let output = self
            .execute(Some(database), &sql, Duration::from_secs(310), false)
            .await?;
        let counts = output
            .trim_end()
            .split('\t')
            .map(str::parse::<u64>)
            .collect::<Result<Vec<_>, _>>()?;
        ensure!(
            counts.len() == tables.len(),
            "incomplete database row counts"
        );
        Ok(counts)
    }

    /// Use the live listener when a saved profile is not available. A saved
    /// profile may point to this exact same server.
    pub(crate) async fn maintenance_endpoint(&self) -> Result<(&str, i64)> {
        if let Self::Saved(profile) = self {
            let conn = &profile.connection;
            return Ok((&conn.host, conn.port));
        }
        let sql = if self.engine() == "mysql" {
            "SELECT HEX(CAST(@@port AS CHAR))"
        } else {
            "SELECT COALESCE(inet_server_port(),current_setting('port')::integer)"
        };
        let ports = self.rows::<u16>(None, sql).await?;
        let [port] = ports.as_slice() else {
            bail!("cannot identify local database port")
        };
        ensure!(*port > 0, "database has no active TCP port");
        Ok(("localhost", i64::from(*port)))
    }
}

impl Operation {
    pub(crate) fn action(self) -> &'static str {
        match self {
            Self::Count => "sql.count",
            Self::Analyze => "sql.analyze",
            Self::Optimize => "sql.optimize",
            Self::Repair => "sql.repair",
            Self::Vacuum => "sql.vacuum",
            Self::VacuumFull => "sql.vacuum_full",
            Self::Repack => "sql.repack",
        }
    }

    fn supported(self, source: &Source, engine: &str) -> bool {
        match source.engine() {
            "postgres" => match self {
                Self::Repack => matches!(source, Source::Installed { .. }) && engine == "TABLE",
                Self::Count | Self::Analyze | Self::Vacuum | Self::VacuumFull => {
                    matches!(engine, "TABLE" | "MATERIALIZED VIEW")
                }
                _ => false,
            },
            "mysql" => match self {
                Self::Count => matches!(
                    engine,
                    "InnoDB" | "MyISAM" | "Aria" | "ARCHIVE" | "CSV" | "MEMORY"
                ),
                Self::Analyze => matches!(engine, "InnoDB" | "MyISAM" | "Aria"),
                Self::Optimize => matches!(engine, "InnoDB" | "MyISAM" | "Aria" | "ARCHIVE"),
                Self::Repair => matches!(engine, "MyISAM" | "Aria" | "ARCHIVE" | "CSV"),
                _ => false,
            },
            _ => false,
        }
    }

    pub(super) fn available(source: &Source, table: &Relation) -> Vec<Self> {
        let mysql = source.engine() == "mysql";
        if table.revision.is_none()
            || !valid_identifier(&table.name, mysql)
            || !valid_identifier(&table.namespace, mysql)
        {
            return vec![];
        }
        [
            Self::Count,
            Self::Analyze,
            Self::Optimize,
            Self::Repair,
            Self::Vacuum,
            Self::VacuumFull,
            Self::Repack,
        ]
        .into_iter()
        .filter(|&op| {
            op.supported(source, &table.engine)
                && (op != Self::Repack || table.repack == Some(true))
        })
        .collect()
    }
}

impl Selection {
    pub(crate) fn label(&self) -> String {
        if self.namespace.contains('.') || self.name.contains('.') {
            format!(r#""{}"."{}""#, self.namespace, self.name)
        } else {
            format!("{}.{}", self.namespace, self.name)
        }
    }
}

impl Plan {
    pub(crate) fn validate(&self, source: &Source) -> Result<()> {
        validate_database(source.engine(), &self.database)?;
        ensure!(
            application_database(source.engine(), &self.database),
            "select an application database"
        );
        ensure!(
            (1..=50).contains(&self.tables.len()),
            "select 1 to 50 tables"
        );
        ensure!(
            self.confirmation == self.database,
            "confirm the database name"
        );
        let mysql = source.engine() == "mysql";
        let mut names = HashSet::new();
        for item in &self.tables {
            ensure!(
                self.operation.supported(source, &item.engine),
                "unsupported maintenance operation for storage engine"
            );
            ensure!(
                valid_identifier(&item.name, mysql)
                    && valid_identifier(&item.namespace, mysql)
                    && (!mysql || item.namespace == self.database)
                    && names.insert((&item.namespace, &item.name)),
                "invalid or duplicate table"
            );
            ensure!(
                !item.revision.is_empty()
                    && item.revision.len() <= 2048
                    && item
                        .revision
                        .bytes()
                        .all(|v| v.is_ascii_hexdigit() || v == b':'),
                "invalid table identity"
            );
        }
        Ok(())
    }

    pub(crate) async fn execute(&self, source: &Source, table: &Selection) -> Result<Option<u64>> {
        let timeout = Duration::from_secs(30 * 60);
        let mysql = source.engine() == "mysql";
        let sql = if mysql {
            self.mysql(table)?
        } else {
            self.postgres(table)?
        };
        let output = source
            .execute(Some(&self.database), &sql, timeout, true)
            .await?;
        let result = output.trim();
        ensure!(
            result != "changed",
            "table changed or no longer visible, refresh inventory"
        );
        if self.operation == Operation::Count {
            let n = result
                .parse()
                .map_err(|_| anyhow::anyhow!("could not verify row count"))?;
            return Ok(Some(n));
        }
        if mysql {
            mysql_status(result)?;
        } else if self.operation == Operation::Repack {
            ensure!(result == "eligible", "table not eligible for pg_repack");
            self.repack(source, table, timeout).await?;
        } else {
            ensure!(result == "completed", "could not verify maintenance result");
        }
        Ok(None)
    }

    fn mysql(&self, table: &Selection) -> Result<String> {
        let Selection {
            name,
            engine,
            revision,
            ..
        } = table;
        let database = &self.database;
        let qualified = format!("`{database}`.`{name}`");
        let statement = match self.operation {
            Operation::Count => format!("SELECT COUNT(*) FROM {qualified}"),
            Operation::Analyze => format!("ANALYZE TABLE {qualified}"),
            Operation::Optimize => format!("OPTIMIZE TABLE {qualified}"),
            Operation::Repair => format!("REPAIR TABLE {qualified}"),
            _ => bail!("unsupported MySQL operation"),
        };
        let name_hex = hex::encode_upper(name);
        let sql = hex::encode(statement);
        Ok(format!(
            "SET SESSION lock_wait_timeout=5;
            SET @eligible=EXISTS(SELECT 1 FROM information_schema.tables
                WHERE HEX(TABLE_SCHEMA)=HEX('{database}') AND HEX(TABLE_NAME)='{name_hex}'
                AND ENGINE='{engine}' AND ({MYSQL_REV})='{revision}');
            SET @statement=IF(@eligible,CONVERT(UNHEX('{sql}') USING utf8mb4),'SELECT ''changed''');
            PREPARE maintain_table FROM @statement;
            EXECUTE maintain_table;
            DEALLOCATE PREPARE maintain_table;\n"
        ))
    }

    fn postgres(&self, table: &Selection) -> Result<String> {
        let Selection {
            name,
            namespace,
            revision,
            engine,
        } = table;
        let relation = format!(r#""{namespace}"."{name}""#);
        let kind = if engine == "TABLE" { "r" } else { "m" };
        let (predicate, command) = match self.operation {
            Operation::Count => ("TRUE", format!("SELECT count(*) FROM ONLY {relation}")),
            Operation::Analyze => ("TRUE", format!("ANALYZE {relation};\nSELECT 'completed'")),
            Operation::Vacuum => ("TRUE", format!("VACUUM {relation};\nSELECT 'completed'")),
            Operation::VacuumFull => (
                "TRUE",
                format!("VACUUM (FULL, ANALYZE) {relation};\nSELECT 'completed'"),
            ),
            Operation::Repack => (PG_REPACK, "SELECT 'eligible'".into()),
            _ => bail!("unsupported PostgreSQL operation"),
        };
        // psql evaluates the guard before VACUUM, which cannot run inside a transaction.
        Ok(format!(
            r#"SET search_path=pg_catalog;
SET client_min_messages=warning;
SET lock_timeout='5s';
SET statement_timeout='29min';
SELECT EXISTS(SELECT FROM {PG_FROM} WHERE {PG_USER} AND c.relkind='{kind}'
 AND s.schemaname='{namespace}' AND s.relname='{name}' AND ({PG_REV})='{revision}'
 AND ({predicate}) AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent=c.oid)) AS eligible
\gset
\if :eligible
{command};
\else
SELECT 'changed';
\endif
"#
        ))
    }

    async fn repack(&self, source: &Source, table: &Selection, limit: Duration) -> Result<()> {
        let mut cmd =
            Command::from(source.recipe_command("inventory_repack", Some(&self.database))?);
        cmd.env(
            "ARG_RELATION",
            format!(r#""{}"."{}""#, table.namespace, table.name),
        );
        client::execute(cmd, "pg_repack", None, limit).await?;
        // A skipped table can still give a zero exit code. Check that the
        // original relation is present and its physical file was replaced.
        let mut identity = table.revision.split(':').map(|value| value.parse::<u32>());
        let (Some(Ok(oid)), Some(Ok(file))) = (identity.next(), identity.next()) else {
            bail!("invalid relation identity");
        };
        let sql = format!(
            "SELECT to_json(c.relfilenode<>{file}) FROM {PG_FROM} WHERE c.oid={oid} AND {PG_USER}
             AND s.schemaname='{}' AND s.relname='{}'",
            table.namespace, table.name
        );
        let rows = source.rows::<bool>(Some(&self.database), &sql).await?;
        ensure!(
            rows == [true],
            "pg_repack skipped the table or the rewrite could not be verified"
        );
        Ok(())
    }
}

// MySQL may return exit status 0 with an Error/Warning row. Never treat a
// successful client exit or InnoDB's rebuild note alone as completion.
fn mysql_status(output: &str) -> Result<()> {
    let mut completed = false;
    for line in output.lines() {
        let mut fields = line.splitn(4, '\t').skip(2);
        match (fields.next(), fields.next()) {
            (Some("note"), Some(_)) => (),
            (Some("status"), Some("OK" | "Table is already up to date")) => completed = true,
            (Some("warning" | "error"), Some(detail)) => {
                bail!("maintenance rejected: {}", client::client_error(detail))
            }
            _ => bail!("server did not confirm table maintenance"),
        }
    }
    ensure!(completed, "missing table maintenance status");
    Ok(())
}
