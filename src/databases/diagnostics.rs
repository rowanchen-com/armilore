//! Typed, bounded reports shared by containers and saved SQL profiles.
//! Clients select a report, never a command or a SQL fragment.
mod activity;
pub(crate) mod maintenance;
mod relations;
pub(crate) use activity::Disconnect;
use relations::Sort;
mod statements;

use super::{ProfileCreds, application_database, client, validate_database};
use crate::catalog::AppPackage;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{path::PathBuf, time::Duration};

const PAGE_SIZE: u32 = 50;

pub(crate) fn instance_engine(pkg: &AppPackage) -> Option<&'static str> {
    let view = pkg.inventory.as_ref()?;
    match (view.diagnostics.as_str(), view.client.as_str()) {
        ("mysql", "mysql" | "mariadb") => Some("mysql"),
        ("postgres", "postgres") => Some("postgres"),
        _ => None,
    }
}

pub(crate) enum Source {
    Saved(ProfileCreds),
    Installed {
        profile: ProfileCreds,
        sql_import: bool,
        sql_copy: bool,
        dir: PathBuf,
    },
}

impl Source {
    pub(crate) fn profile(&self) -> &ProfileCreds {
        match self {
            Self::Saved(p) | Self::Installed { profile: p, .. } => p,
        }
    }

    pub(crate) fn engine(&self) -> &str {
        &self.profile().connection.engine
    }

    pub(crate) async fn rows<T: DeserializeOwned>(
        &self,
        database: Option<&str>,
        sql: &str,
    ) -> Result<Vec<T>> {
        let mysql = self.engine() == "mysql";
        let batch = if mysql {
            let select = database
                .map(|name| format!("USE `{name}`;\n"))
                .unwrap_or_default();
            format!("{select}START TRANSACTION READ ONLY;\n{sql};\nROLLBACK;\n")
        } else {
            format!(
                "BEGIN READ ONLY;\nSET LOCAL search_path=pg_catalog;\nSET LOCAL statement_timeout='10s';\n{sql};\nROLLBACK;\n"
            )
        };
        let output = self.batch(database, &batch).await?;
        // MySQL's batch output escapes JSON a second time. HEX also preserves newlines,
        // literal backslashes and tabs in identifiers on MariaDB.
        output
            .lines()
            .map(|line| {
                let bytes;
                let raw = if mysql {
                    bytes = hex::decode(line).context("invalid SQL report encoding")?;
                    bytes.as_slice()
                } else {
                    line.as_bytes()
                };
                serde_json::from_slice(raw).context("invalid SQL report row")
            })
            .collect()
    }

    async fn batch(&self, database: Option<&str>, batch: &str) -> Result<String> {
        self.execute(database, batch, Duration::from_secs(15), false)
            .await
    }

    pub(super) async fn execute(
        &self,
        database: Option<&str>,
        batch: &str,
        timeout: Duration,
        maintenance: bool,
    ) -> Result<String> {
        let p = self.profile();
        if self.engine() == "mysql" {
            client::mysql_with_timeout(p, batch, timeout).await
        } else {
            let command =
                client::postgres_command(p, database.unwrap_or("postgres"), false).await?;
            client::execute_batch(command, "psql", Some(batch), timeout, maintenance).await
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "view", rename_all = "snake_case")]
pub(crate) enum Inspection {
    Tables {
        database: String,
        #[serde(default)]
        sort: Sort,
        #[serde(default)]
        ascending: bool,
        search: String,
        page: u32,
    },
    Sessions {
        search: String,
        active_only: bool,
        database: Option<String>,
        page: u32,
    },
    Statements {
        order: Order,
    },
    SlowLog,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Order {
    Mean,
    Max,
    Total,
    Calls,
}

impl Inspection {
    pub(crate) async fn run(self, source: Source) -> Result<Value> {
        ensure!(
            matches!(source.engine(), "mysql" | "postgres"),
            "unsupported SQL engine"
        );
        let (view, mut data) = match self {
            Self::Tables {
                database,
                sort,
                ascending,
                search,
                page,
            } => {
                validate_database(source.engine(), &database)?;
                ensure!(
                    application_database(source.engine(), &database),
                    "select an application database"
                );
                let filter = Filter::new(&search, page)?;
                (
                    "tables",
                    source.tables(&database, &filter, sort, ascending).await?,
                )
            }
            Self::Sessions {
                search,
                active_only,
                database,
                page,
            } => (
                "sessions",
                source
                    .sessions(
                        &Filter::new(&search, page)?,
                        active_only,
                        database.as_deref(),
                    )
                    .await?,
            ),
            Self::Statements { order } => ("statements", source.statements(order).await?),
            Self::SlowLog => ("slow_log", source.slow_log().await?),
        };
        data["view"] = json!(view);
        Ok(data)
    }
}

struct Filter {
    hex: String,
    offset: u32,
}

impl Filter {
    fn new(text: &str, page: u32) -> Result<Self> {
        ensure!(
            text.len() <= 384 && !text.chars().any(char::is_control),
            "invalid search text"
        );
        Ok(Self {
            hex: hex::encode(text.trim()),
            offset: page.checked_mul(PAGE_SIZE).context("invalid page")?,
        })
    }

    fn predicate(&self, mysql: bool, fields: &str) -> String {
        if self.hex.is_empty() {
            return "TRUE".into();
        }
        let h = &self.hex;
        if mysql {
            format!(
                "LOCATE(LOWER(CONVERT(UNHEX('{h}') USING utf8mb4)), LOWER(CONVERT(CONCAT_WS(' ',{fields}) USING utf8mb4))) > 0"
            )
        } else {
            format!(
                "strpos(lower(concat_ws(' ',{fields})),lower(convert_from(decode('{h}','hex'),'UTF8')))>0"
            )
        }
    }
}

#[derive(Deserialize, Serialize)]
struct PageRow<T> {
    #[serde(skip_serializing)]
    matches: u64,
    #[serde(skip_serializing)]
    summary: Option<u64>,
    #[serde(flatten)]
    row: T,
}

fn report<T: Serialize>(rows: Vec<PageRow<T>>) -> Value {
    json!({"total":rows.first().map_or(0,|r|r.matches),"summary":rows.first().and_then(|r|r.summary),
        "page_size":PAGE_SIZE,"rows":rows})
}
