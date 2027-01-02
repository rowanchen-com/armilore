//! Options from interactive creation only. Restores keep the exact settings
//! recorded by the backup job.
use super::super::{
    ProfileCreds, application_database, run_mysql, run_psql, validate_database, validate_sql_ident,
};
use anyhow::{Result, bail, ensure};
use serde::Deserialize;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Options {
    collation: String,
    encoding: String,
    template: String,
    owner: String,
}

impl Options {
    pub(crate) async fn create(
        &self,
        p: &ProfileCreds,
        name: &str,
        charset: &str,
        local: bool,
    ) -> Result<()> {
        let engine = p.connection.engine.as_str();
        validate_database(engine, name)?;
        ensure!(
            application_database(engine, name),
            "select an application database"
        );
        match engine {
            "mysql" => {
                let charset = charset.to_ascii_lowercase();
                let allowed: &[&str] = match charset.as_str() {
                    "utf8mb4" => &[
                        "utf8mb4_unicode_ci",
                        "utf8mb4_general_ci",
                        "utf8mb4_bin",
                        "utf8mb4_0900_ai_ci",
                    ],
                    "utf8" => &["utf8_unicode_ci", "utf8_general_ci", "utf8_bin"],
                    "gbk" => &["gbk_chinese_ci", "gbk_bin"],
                    "latin1" => &["latin1_swedish_ci", "latin1_general_ci", "latin1_bin"],
                    _ => bail!("unsupported character set"),
                };
                let collation = if self.collation.is_empty() {
                    String::new()
                } else {
                    ensure!(
                        allowed.contains(&self.collation.as_str()),
                        "invalid collation for the selected character set"
                    );
                    format!(" COLLATE {}", self.collation)
                };
                run_mysql(
                    p,
                    &format!("CREATE DATABASE `{name}` CHARACTER SET {charset}{collation};"),
                )
                .await?;
            }
            "postgres" => {
                let encoding = match self.encoding.as_str() {
                    "" | "UTF8" => "UTF8",
                    "LATIN1" => "LATIN1",
                    "WIN1252" => "WIN1252",
                    _ => bail!("unsupported encoding"),
                };
                let template = match self.template.as_str() {
                    "" if !local => "template1",
                    "" | "template0" => "template0",
                    "template1" => "template1",
                    _ => bail!("invalid template"),
                };
                let mut options = format!("TEMPLATE {template} ENCODING '{encoding}'");
                if encoding != "UTF8" {
                    ensure!(
                        template == "template0",
                        "select template0 for an alternate encoding"
                    );
                    options.push_str(" LC_COLLATE 'C' LC_CTYPE 'C'");
                }
                if !self.owner.is_empty() {
                    let role = validate_sql_ident(&self.owner)?;
                    ensure!(
                        role.len() <= 63 && !role.to_lowercase().starts_with("pg_"),
                        "invalid owner"
                    );
                    options.push_str(&format!(" OWNER \"{role}\""));
                }
                run_psql(p, &format!("CREATE DATABASE \"{name}\" {options};")).await?;
                if local {
                    run_psql(
                        p,
                        &format!("REVOKE CONNECT ON DATABASE \"{name}\" FROM PUBLIC;"),
                    )
                    .await?;
                }
            }
            _ => bail!("unsupported database protocol"),
        }
        Ok(())
    }
}
