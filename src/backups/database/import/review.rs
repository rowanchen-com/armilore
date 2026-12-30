//! Connection counts and disk usage can fluctuate. Bind the review to
//! the database identity and its dependants, not those transient values.
use crate::{
    databases::{bindings::Bindings, diagnostics::Source},
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;

#[derive(Serialize)]
pub(super) struct Impact {
    pub tables: u64,
    pub used_bytes: u64,
    pub sessions: u64,
    pub sites: BTreeSet<String>,
    pub schedules: BTreeSet<String>,
    #[serde(skip)]
    pub server: serde_json::Map<String, Value>,
}
impl Impact {
    pub fn identity(&self) -> Value {
        json!([self.server, self.sites, self.schedules])
    }
}
#[derive(Deserialize)]
struct Inventory {
    sessions: u64,
    used_bytes: u64,
    #[serde(flatten)]
    identity: serde_json::Map<String, Value>,
}

pub(super) async fn inspect(state: &AppState, source: &Source, database: &str) -> Result<Impact> {
    let sql = if source.engine() == "mysql" {
        "SELECT HEX(JSON_OBJECT('server',@@server_id,'port',CAST(@@port AS UNSIGNED),'node',HEX(@@hostname),'version',VERSION(),'case_mode',CAST(@@lower_case_table_names AS UNSIGNED),
          'sessions',(SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE DB=DATABASE() AND ID<>CONNECTION_ID()),
          'used_bytes',(SELECT CAST(COALESCE(SUM(DATA_LENGTH+INDEX_LENGTH),0) AS UNSIGNED) FROM information_schema.TABLES t
          WHERE HEX(t.TABLE_SCHEMA)=HEX(s.SCHEMA_NAME)),'charset',s.DEFAULT_CHARACTER_SET_NAME,
          'collation',s.DEFAULT_COLLATION_NAME,'tables',(SELECT COUNT(*) FROM information_schema.tables t
          WHERE HEX(t.TABLE_SCHEMA)=HEX(s.SCHEMA_NAME)),
          'created',(SELECT MAX(CREATE_TIME) FROM information_schema.tables t WHERE HEX(t.TABLE_SCHEMA)=HEX(s.SCHEMA_NAME))))
         FROM information_schema.schemata s WHERE HEX(s.SCHEMA_NAME)=HEX(DATABASE())"
    } else {
        "SELECT json_build_object('oid',d.oid::text,'port',COALESCE(inet_server_port(),current_setting('port')::integer),
           'version',current_setting('server_version'),'major',current_setting('server_version_num')::integer/10000,
           'sessions',(SELECT count(*) FROM pg_stat_activity WHERE datid=d.oid AND pid<>pg_backend_pid()),
           'used_bytes',pg_database_size(d.oid),'owner',d.datdba::text,
           'tables',(SELECT count(*) FROM pg_stat_user_tables),
           'last',(SELECT max(relid::bigint) FROM pg_stat_user_tables))
           FROM pg_database d WHERE datname=current_database() AND NOT datistemplate AND NOT pg_is_in_recovery()"
    };

    let mut rows = source.rows::<Inventory>(Some(database), sql).await?;
    ensure!(
        rows.len() == 1,
        "select an accessible, writable application database"
    );
    let row = rows.remove(0);
    let links = match source {
        Source::Saved(profile) => Bindings::for_database(&state.db, &profile.connection, database)?,
        Source::Installed { .. } => {
            let port = row
                .identity
                .get("port")
                .and_then(Value::as_i64)
                .context("cannot identify native server")?;
            Bindings::for_endpoint(&state.db, source.engine(), "localhost", port, database)?
        }
    };
    Ok(Impact {
        tables: row
            .identity
            .get("tables")
            .and_then(Value::as_u64)
            .context("invalid SQL inventory")?,
        sessions: row.sessions,
        used_bytes: row.used_bytes,
        server: row.identity,
        sites: links.sites,
        schedules: links.schedules,
    })
}
