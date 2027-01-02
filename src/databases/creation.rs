//! Preserve charset, collation and locale when restoring or copying a database.
mod options;
use super::{application_database, diagnostics::Source, validate_database};
use anyhow::{Context, Result, bail, ensure};
pub(crate) use options::Options;
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "engine", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Defaults {
    Mysql {
        charset: String,
        collation: String,
    },
    Postgres {
        encoding: String,
        collate: String,
        ctype: String,
        provider: Option<String>,
        locale: Option<String>,
        rules: Option<String>,
    },
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Existing {
    oid: Option<String>,
    pub defaults: Defaults,
}

pub(crate) fn lookup(engine: &str, name: &str) -> Result<String> {
    validate_database(engine, name)?;
    ensure!(!name.is_empty(), "select a single database");
    match engine {
        "mysql" => Ok(format!(
            "SELECT HEX(JSON_OBJECT('oid', NULL, 'defaults', JSON_OBJECT('engine','mysql',
               'charset', DEFAULT_CHARACTER_SET_NAME,'collation',DEFAULT_COLLATION_NAME)))
             FROM information_schema.SCHEMATA
             WHERE CAST(SCHEMA_NAME AS BINARY)=CAST('{name}' AS BINARY)"
        )),
        "postgres" => Ok(format!(
            "SELECT json_build_object('oid', d.oid::text,'defaults', json_build_object(
                        'engine','postgres','encoding',pg_encoding_to_char(d.encoding),
                        'collate',d.datcollate,'ctype',d.datctype,
                        'provider',to_jsonb(d)->>'datlocprovider',
                        'locale',coalesce(to_jsonb(d)->>'datlocale',to_jsonb(d)->>'daticulocale'),
                        'rules',to_jsonb(d)->>'daticurules'))
                     FROM pg_catalog.pg_database d WHERE d.datname='{name}'"
        )),
        _ => bail!("unsupported database engine"),
    }
}

pub(crate) fn statement(engine: &str, name: &str, defaults: Option<&Defaults>) -> Result<String> {
    validate_database(engine, name)?;
    ensure!(
        application_database(engine, name),
        "select an application database"
    );
    match engine {
        "mysql" => {
            let options = match defaults {
                Some(Defaults::Mysql { charset, collation }) => {
                    for word in [charset, collation] {
                        ensure!(
                            !word.is_empty()
                                && word.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'),
                            "unexpected MySQL database defaults"
                        );
                    }
                    format!(" CHARACTER SET {charset} COLLATE {collation}")
                }
                None => String::new(),
                _ => bail!("backup engine changed"),
            };
            Ok(format!("CREATE DATABASE `{name}`{options};"))
        }
        "postgres" => {
            let mut options = String::from(" TEMPLATE template0");
            match defaults {
                Some(Defaults::Postgres {
                    encoding,
                    collate,
                    ctype,
                    provider,
                    locale,
                    rules,
                }) => {
                    for (key, value) in [
                        ("ENCODING", encoding),
                        ("LC_COLLATE", collate),
                        ("LC_CTYPE", ctype),
                    ] {
                        pg_option(&mut options, key, value)?;
                    }
                    match provider.as_deref() {
                        None => (),
                        Some("c") => options.push_str(" LOCALE_PROVIDER libc"),
                        Some("b") | Some("i") => {
                            let (provider, key) = if provider.as_deref() == Some("i") {
                                ("icu", "ICU_LOCALE")
                            } else {
                                ("builtin", "BUILTIN_LOCALE")
                            };
                            options.push_str(&format!(" LOCALE_PROVIDER {provider}"));
                            pg_option(
                                &mut options,
                                key,
                                locale.as_deref().context("missing database locale")?,
                            )?;
                            if let Some(rules) = rules {
                                pg_option(&mut options, "ICU_RULES", rules)?;
                            }
                        }
                        _ => bail!("unknown PostgreSQL locale provider"),
                    }
                }
                None => (),
                _ => bail!("backup engine changed"),
            }
            Ok(format!("CREATE DATABASE \"{name}\"{options};"))
        }
        _ => bail!("unsupported database engine"),
    }
}

impl Source {
    pub(crate) async fn database_settings(&self, name: &str) -> Result<Option<Existing>> {
        let sql = lookup(self.engine(), name)?;
        let mut rows = self.rows::<Existing>(None, &sql).await?;
        ensure!(rows.len() <= 1, "ambiguous database name");
        Ok(rows.pop())
    }

    pub(crate) async fn creation_server(&self) -> Result<serde_json::Value> {
        use serde_json::Value;
        let query = if self.engine() == "mysql" {
            "SELECT HEX(JSON_OBJECT('id',@@server_id,'node',HEX(@@hostname),'version',VERSION(),
            'port',CAST(@@port AS UNSIGNED),'user',HEX(CURRENT_USER()),'case_mode',CAST(@@lower_case_table_names AS UNSIGNED))) WHERE @@global.read_only=0"
        } else {
            "SELECT json_build_object('address',inet_server_addr(),'port',COALESCE(inet_server_port(),current_setting('port')::integer),
            'version',current_setting('server_version'),'major',current_setting('server_version_num')::integer/10000,'user',current_user)
         FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolcreatedb) AND NOT pg_is_in_recovery()"
        };
        let mut server = self.rows::<Value>(None, query).await?;
        server
            .pop()
            .context("destination server is read-only or lacks create database privileges")
    }

    pub(crate) async fn create_empty(&self, name: &str, defaults: Option<&Defaults>) -> Result<()> {
        // CREATE DATABASE must fail if the destination appeared after review.
        let sql = statement(self.engine(), name, defaults)?;
        self.execute(None, &sql, Duration::from_secs(120), false)
            .await?;
        if self.engine() == "postgres" {
            self.execute(
                None,
                &format!("REVOKE CONNECT ON DATABASE \"{name}\" FROM PUBLIC;"),
                Duration::from_secs(15),
                false,
            )
            .await?;
        }
        Ok(())
    }
}

fn pg_option(options: &mut String, key: &str, value: &str) -> Result<()> {
    ensure!(
        !value.chars().any(char::is_control),
        "unsupported PostgreSQL locale setting"
    );
    let quoted = value.replace('\\', "\\\\").replace('\'', "''");
    options.push_str(&format!(" {key} E'{quoted}'"));
    Ok(())
}
