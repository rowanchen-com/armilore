//! Container inventory is queried with the same non-interactive client as diagnostics.
use super::diagnostics::Source;
use crate::catalog::AppPackage;
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

pub(crate) async fn load(package: &AppPackage, source: &Source) -> Result<Value> {
    let view = package
        .inventory
        .as_ref()
        .context("missing SQL inventory")?;
    let (columns, accounts): (&[_], &[_]) = match source.engine() {
        "mysql" => (
            &["database", "encoding", "collation"],
            &["user", "host", "access"],
        ),
        "postgres" => (
            &["database", "owner", "encoding", "size"],
            &["user", "access", "expiry"],
        ),
        _ => bail!("unsupported SQL inventory"),
    };
    ensure!(
        view.columns
            .iter()
            .map(|c| c.key.as_str())
            .eq(columns.iter().copied())
            && view
                .account_columns
                .iter()
                .map(|c| c.key.as_str())
                .eq(accounts.iter().copied()),
        "unsupported SQL inventory columns"
    );
    let (rows, accounts) = tokio::join!(database_rows(source), account_rows(source));
    let rows = rows?;
    let (accounts, warning) = match accounts {
        Ok(items) => (items, None),
        Err(err) => (Vec::new(), Some(err.to_string())),
    };
    let (selectable, unsupported): (Vec<_>, Vec<_>) = rows
        .iter()
        .filter_map(|row| row.first())
        .filter(|name| super::application_database(source.engine(), name))
        .partition(|name| super::validate_database(source.engine(), name).is_ok());
    Ok(json!({
        "databases": rows,
        "accounts": accounts,
        "columns": view.columns,
        "account_columns": view.account_columns,
        "warning": warning,
        "sql_copy": view.sql_copy,
        "sql_import": view.sql_import,
        "diagnostics": source.engine(),
        "mysql_accounts": source.engine() == "mysql",
        "backup_names": selectable,
        "backup_unsupported": unsupported,
    }))
}

// Scheduled discovery needs no account query or JSON round-trip.
pub(crate) async fn database_rows(source: &Source) -> Result<Vec<Vec<String>>> {
    let sql = match source.engine() {
        "mysql" => {
            "SELECT HEX(JSON_ARRAY(SCHEMA_NAME,DEFAULT_CHARACTER_SET_NAME,DEFAULT_COLLATION_NAME))
          FROM information_schema.SCHEMATA
          WHERE SCHEMA_NAME NOT IN ('mysql','sys','information_schema','performance_schema')
          ORDER BY SCHEMA_NAME"
        }
        "postgres" => {
            "SELECT json_build_array(datname,pg_get_userbyid(datdba),pg_encoding_to_char(encoding),
             pg_size_pretty(pg_database_size(oid)))
          FROM pg_database WHERE NOT datistemplate AND datallowconn AND datname<>'postgres'
          ORDER BY datname"
        }
        _ => bail!("unsupported SQL inventory"),
    };
    source.rows(None, sql).await
}

async fn account_rows(source: &Source) -> Result<Vec<Vec<String>>> {
    let sql = match source.engine() {
        "mysql" => "SELECT HEX(JSON_ARRAY(u.User,u.Host,
            COALESCE(GROUP_CONCAT(DISTINCT REPLACE(d.Db,CONCAT(CHAR(92),'_'),'_') ORDER BY d.Db SEPARATOR ', '),'-')))
          FROM mysql.user u LEFT JOIN mysql.db d ON u.User=d.User AND u.Host=d.Host
          WHERE u.User NOT IN ('root','mysql','mariadb','rdsadmin','')
            AND u.User NOT LIKE 'mysql.%' AND u.User NOT LIKE 'mariadb.%'
          GROUP BY u.User,u.Host ORDER BY u.User,u.Host",
        "postgres" => "SELECT json_build_array(r.rolname,
           coalesce((SELECT string_agg(d.datname, ', ' ORDER BY d.datname)
              FROM pg_database d WHERE NOT d.datistemplate AND d.datallowconn
                AND d.datname <> 'postgres' AND has_database_privilege(r.oid,d.oid,'CONNECT')),'-'),
           coalesce(r.rolvaliduntil::text,'-'))
          FROM pg_roles r WHERE r.oid>=16384 AND r.rolcanlogin AND r.rolname<>current_user
          ORDER BY r.rolname",
        _ => bail!("unsupported SQL inventory"),
    };
    source.rows(None, sql).await
}
