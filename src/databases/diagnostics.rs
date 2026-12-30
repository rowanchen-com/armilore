//! Typed, bounded reports shared by native recipes and saved SQL profiles.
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
use tokio::process::Command;

const PAGE_SIZE: u32 = 50;

pub(crate) fn native_engine(pkg: &AppPackage) -> Option<&'static str> {
    match pkg.inventory.as_ref()?.diagnostics.as_str() {
        "mysql" => Some("mysql"),
        "postgres" => Some("postgres"),
        _ => None,
    }
}

pub(crate) enum Source {
    Saved(ProfileCreds),
    Installed {
        engine: &'static str,
        sql_import: bool,
        sql_copy: bool,
        dir: PathBuf,
        script: PathBuf,
        root: PathBuf,
    },
}

impl Source {
    pub(crate) fn recipe_command(
        &self,
        action: &'static str,
        database: Option<&str>,
    ) -> Result<std::process::Command> {
        let Self::Installed {
            dir, script, root, ..
        } = self
        else {
            anyhow::bail!("native database required")
        };
        let mut cmd = std::process::Command::new("bash");
        cmd.current_dir(dir)
            .arg(script)
            .arg(action)
            .env("ARMILORE_ROOT", root)
            .env_remove("ARG_USER")
            .env_remove("ARG_DATABASE");
        if let Some(name) = database {
            cmd.env("ARG_DATABASE", name);
        }
        Ok(cmd)
    }

    pub(crate) async fn native_dump(&self, database: &str) -> Result<String> {
        let cmd = self.recipe_command("dump", Some(database))?;
        client::execute(
            cmd.into(),
            "database dump",
            None,
            Duration::from_secs(3 * 3600),
        )
        .await
    }

    pub(crate) async fn restore_empty(&self, database: &str, archive: &str) -> Result<()> {
        let mut cmd = self.recipe_command("restore", Some(database))?;
        cmd.env("ARG_TARGET_MODE", "existing")
            .env("ARG_ARCHIVE", archive);
        client::execute(
            cmd.into(),
            "database restore",
            None,
            Duration::from_secs(3 * 3600),
        )
        .await?;
        Ok(())
    }

    pub(crate) fn engine(&self) -> &str {
        match self {
            Self::Saved(p) => &p.connection.engine,
            Self::Installed { engine, .. } => engine,
        }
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
        let mysql = self.engine() == "mysql";
        match self {
            Self::Saved(p) if mysql => client::mysql_with_timeout(p, batch, timeout).await,
            Self::Saved(p) => {
                client::execute_batch(
                    client::postgres_command(p, database.unwrap_or("postgres"), false),
                    "psql",
                    Some(batch),
                    timeout,
                    maintenance,
                )
                .await
            }
            Self::Installed { .. } => {
                let cmd = Command::from(self.recipe_command(
                    "inventory_diagnostics",
                    if mysql { None } else { database },
                )?);
                client::execute_batch(
                    cmd,
                    if mysql { "mysql" } else { "psql" },
                    Some(batch),
                    timeout,
                    maintenance && !mysql,
                )
                .await
            }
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
