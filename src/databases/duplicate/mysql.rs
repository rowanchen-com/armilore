//! Native InnoDB copy. Only validated identifiers and fixed referential actions
//! enter SQL. Reject schema objects we cannot reproduce before creating anything.
use super::{COPY_TIMEOUT, ProfileCreds, client};
use crate::databases::run_mysql;
use anyhow::{Context, Result, bail, ensure};
use std::{collections::BTreeMap, fmt::Write};

#[derive(PartialEq)]
struct ForeignKey {
    parent: String,
    columns: Vec<String>,
    references: Vec<String>,
    update: String,
    delete: String,
}

#[derive(PartialEq)]
pub(super) struct Tables {
    source: String,
    charset: String,
    collation: String,
    columns: BTreeMap<String, Vec<String>>,
    keys: BTreeMap<(String, String), ForeignKey>,
    counters: BTreeMap<String, u64>,
}

fn name(raw: &str) -> Result<String> {
    ensure!(
        !raw.is_empty()
            && raw.len() <= 64
            && raw
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-$".contains(&b)),
        "unsupported identifier in MySQL schema"
    );
    Ok(format!("`{raw}`"))
}

fn action(rule: &str) -> Result<String> {
    ensure!(
        matches!(rule, "RESTRICT" | "NO ACTION" | "CASCADE" | "SET NULL"),
        "unsupported foreign key action"
    );
    Ok(rule.to_owned())
}

impl Tables {
    pub(super) async fn prepare(p: &ProfileCreds, source: &str) -> Result<Self> {
        // source has passed validate_name. Read only metadata, never dump routines,
        // triggers or other executable SQL into the administrative client.
        let info=run_mysql(p,&format!(
            "SELECT DEFAULT_CHARACTER_SET_NAME,DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA WHERE CAST(SCHEMA_NAME AS BINARY)=CAST('{source}' AS BINARY);
             SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE CAST(TABLE_SCHEMA AS BINARY)=CAST('{source}' AS BINARY) AND (TABLE_TYPE<>'BASE TABLE' OR COALESCE(ENGINE,'')<>'InnoDB'))
                  + (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE CAST(TRIGGER_SCHEMA AS BINARY)=CAST('{source}' AS BINARY))
                  + (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE CAST(ROUTINE_SCHEMA AS BINARY)=CAST('{source}' AS BINARY))
                  + (SELECT COUNT(*) FROM information_schema.EVENTS WHERE CAST(EVENT_SCHEMA AS BINARY)=CAST('{source}' AS BINARY));"
        )).await?;
        let mut lines = info.lines();
        let (charset, collation) = lines
            .next()
            .and_then(|l| l.split_once('\t'))
            .context("cannot read source database settings")?;
        ensure!(
            lines.next() == Some("0") && lines.next().is_none(),
            "only InnoDB tables without views, triggers, routines or events can be cloned"
        );
        for word in [charset, collation] {
            ensure!(
                !word.is_empty() && word.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'),
                "unexpected MySQL charset or collation"
            );
        }
        let mut columns = BTreeMap::<String, Vec<String>>::new();
        let rows = run_mysql(
            p,
            &format!(
                "SELECT TABLE_NAME,COLUMN_NAME,EXTRA FROM information_schema.COLUMNS
             WHERE CAST(TABLE_SCHEMA AS BINARY)=CAST('{source}' AS BINARY) ORDER BY TABLE_NAME,ORDINAL_POSITION;"
            ),
        )
        .await?;
        for line in rows.lines() {
            let fields = line.split('\t').collect::<Vec<_>>();
            let [table, column, extra] = fields.as_slice() else {
                bail!("invalid column metadata")
            };
            let list = columns.entry(name(table)?).or_default();
            // DEFAULT_GENERATED is writable, virtual and stored generated columns are not.
            let extra = extra.to_ascii_uppercase();
            if !extra.contains("VIRTUAL GENERATED") && !extra.contains("STORED GENERATED") {
                list.push(name(column)?);
            }
        }
        ensure!(
            columns.values().all(|v| !v.is_empty()),
            "table without writable columns"
        );
        // LIKE and INSERT alone can reset the next ID when high rows were deleted.
        // Read fresh metadata even when the server normally caches table statistics.
        let inventory = run_mysql(
            p,
            &format!(
                "/*!80000 SET SESSION information_schema_stats_expiry=0 */;
            SELECT TABLE_NAME,COALESCE(AUTO_INCREMENT,0) FROM information_schema.TABLES
             WHERE CAST(TABLE_SCHEMA AS BINARY)=CAST('{source}' AS BINARY);"
            ),
        )
        .await?;
        let mut counters = BTreeMap::new();
        for line in inventory.lines() {
            let (table, next) = line.split_once('\t').context("invalid table metadata")?;
            let table = name(table)?;
            ensure!(
                columns.contains_key(&table),
                "missing column metadata for {table}"
            );
            counters.insert(table, next.parse::<u64>()?);
        }
        ensure!(
            counters.len() == columns.len(),
            "source table list changed during inspection"
        );
        let mut keys = BTreeMap::new();
        let relations=run_mysql(p,&format!(
            "SELECT k.TABLE_NAME,k.CONSTRAINT_NAME,k.COLUMN_NAME,k.REFERENCED_TABLE_SCHEMA,
                    k.REFERENCED_TABLE_NAME,k.REFERENCED_COLUMN_NAME,r.UPDATE_RULE,r.DELETE_RULE
             FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r
               ON CAST(k.CONSTRAINT_SCHEMA AS BINARY)=CAST(r.CONSTRAINT_SCHEMA AS BINARY)
              AND CAST(k.TABLE_NAME AS BINARY)=CAST(r.TABLE_NAME AS BINARY)
              AND k.CONSTRAINT_NAME=r.CONSTRAINT_NAME
             WHERE CAST(k.TABLE_SCHEMA AS BINARY)=CAST('{source}' AS BINARY) AND k.REFERENCED_TABLE_NAME IS NOT NULL
             ORDER BY k.TABLE_NAME,k.CONSTRAINT_NAME,k.ORDINAL_POSITION;"
        )).await?;
        for line in relations.lines() {
            let fields = line.split('\t').collect::<Vec<_>>();
            let [
                table,
                key,
                column,
                schema,
                parent,
                reference,
                update,
                delete,
            ] = fields.as_slice()
            else {
                bail!("invalid foreign key metadata")
            };
            let (table, parent) = (name(table)?, name(parent)?);
            ensure!(
                *schema == source && columns.contains_key(&table) && columns.contains_key(&parent),
                "cannot copy cross-database foreign keys"
            );
            let item = keys.entry((table, name(key)?)).or_insert(ForeignKey {
                parent,
                columns: Vec::new(),
                references: Vec::new(),
                update: action(update)?,
                delete: action(delete)?,
            });
            item.columns.push(name(column)?);
            item.references.push(name(reference)?);
        }
        Ok(Self {
            source: source.into(),
            charset: charset.into(),
            collation: collation.into(),
            columns,
            keys,
            counters,
        })
    }

    pub(super) fn create_sql(&self, target: &str) -> String {
        format!(
            "CREATE DATABASE `{target}` CHARACTER SET {} COLLATE {};",
            self.charset, self.collation
        )
    }

    pub(super) async fn copy(&self, p: &ProfileCreds, target: &str) -> Result<()> {
        let source = &self.source;
        let mut sql = String::from(
            "SET SESSION sql_mode=CONCAT_WS(',',NULLIF(@@sql_mode,''),'NO_AUTO_VALUE_ON_ZERO','STRICT_ALL_TABLES');\n",
        );
        for (table, next) in &self.counters {
            writeln!(
                sql,
                "CREATE TABLE `{target}`.{table} LIKE `{source}`.{table};"
            )?;
            if *next > 0 {
                writeln!(sql, "ALTER TABLE `{target}`.{table} AUTO_INCREMENT={next};")?;
            }
        }
        sql.push_str("START TRANSACTION WITH CONSISTENT SNAPSHOT;\n");
        for (table, columns) in &self.columns {
            let names = columns.join(",");
            writeln!(
                sql,
                "INSERT INTO `{target}`.{table} ({names}) SELECT {names} FROM `{source}`.{table};\nSELECT ROW_COUNT();\nSELECT COUNT(*) FROM `{target}`.{table};"
            )?;
        }
        sql.push_str("COMMIT;\n");
        // CREATE TABLE LIKE intentionally does not include FK definitions. Restore
        // them after loading all tables so cycles are checked against the new schema.
        for ((table, key), fk) in &self.keys {
            writeln!(
                sql,
                "ALTER TABLE `{target}`.{table} ADD CONSTRAINT {key} FOREIGN KEY ({}) REFERENCES `{target}`.{} ({}) ON UPDATE {} ON DELETE {};",
                fk.columns.join(","),
                fk.parent,
                fk.references.join(","),
                fk.update,
                fk.delete
            )?;
        }
        let counts = client::mysql_with_timeout(p, &sql, COPY_TIMEOUT).await?;
        let mut lines = counts.lines();
        for name in self.columns.keys() {
            let inserted = lines
                .next()
                .context("no row count after insert")?
                .parse::<u64>()?;
            let actual = lines
                .next()
                .context("no row count for copied table")?
                .parse::<u64>()?;
            ensure!(actual == inserted, "row count mismatch in {name}");
        }
        ensure!(lines.next().is_none(), "unexpected row count report");
        ensure!(
            Self::prepare(p, source).await? == *self,
            "source schema changed during copy"
        );
        let mut copied = Self::prepare(p, target).await?;
        copied.source.clone_from(&self.source);
        ensure!(copied == *self, "copied schema differs from source");
        Ok(())
    }
}
