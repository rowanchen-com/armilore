use super::{Filter, PAGE_SIZE, PageRow, Source, report};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize, Serialize)]
struct Session {
    id: u64,
    username: Option<String>,
    peer: Option<String>,
    db: Option<String>,
    state: Option<String>,
    wait: Option<String>,
    seconds: Option<i64>,
    blockers: Option<String>,
    transaction: Option<i64>,
    revision: Option<String>,
}

impl Source {
    pub(super) async fn sessions(
        &self,
        f: &Filter,
        active_only: bool,
        database: Option<&str>,
    ) -> Result<Value> {
        let offset = f.offset;
        let mysql = self.engine() == "mysql";
        let db = match database {
            None => String::new(),
            Some(name) => {
                super::validate_database(self.engine(), name)?;
                ensure!(
                    super::application_database(self.engine(), name),
                    "select an application database"
                );
                let name = hex::encode_upper(name);
                if mysql {
                    format!("AND HEX(p.DB)='{name}'")
                } else {
                    format!("AND datname=convert_from(decode('{name}','hex'),'UTF8')")
                }
            }
        };
        if mysql {
            let search = f.predicate(true, "p.ID,p.USER,p.HOST,p.DB,p.COMMAND,p.STATE");
            let active = if active_only {
                "AND p.COMMAND<>'Sleep'"
            } else {
                ""
            };
            let query = |join: &str, revision: &str| {
                format!(
                    "SELECT HEX(JSON_OBJECT('revision',{revision},
                'id',p.ID,'username',p.USER,'peer',p.HOST,'db',p.DB,'state',p.COMMAND,
                'wait',p.STATE,'seconds',p.TIME,'matches',COUNT(*) OVER(),
                'summary',COUNT(CASE WHEN p.COMMAND<>'Sleep' THEN 1 END) OVER()))
              FROM information_schema.PROCESSLIST p {join}
              WHERE p.ID<>CONNECTION_ID() AND p.COMMAND<>'Daemon' {active} {db} AND {search}
              ORDER BY p.COMMAND='Sleep',p.TIME DESC,p.ID LIMIT {PAGE_SIZE} OFFSET {offset}"
                )
            };
            // An account with PROCESS may still lack SELECT on performance_schema.
            // Keep the list readable, but offer disconnection only for identified threads.
            let sql = query(THREAD_JOIN, MYSQL_REVISION);
            let rows = match self.rows::<PageRow<Session>>(None, &sql).await {
                Ok(rows) => rows,
                Err(e) if e.to_string().ends_with("insufficient privileges") => {
                    self.rows(None, &query("", "NULL")).await?
                }
                Err(e) => return Err(e),
            };
            return Ok(report(rows));
        }
        let search = f.predicate(false, "pid,usename,client_addr,datname,state,wait_event");
        let active = if active_only {
            "AND state='active'"
        } else {
            ""
        };
        let sql = format!("SELECT row_to_json(t) FROM (
              SELECT {POSTGRES_REVISION} AS revision,pid AS id,usename AS username,host(client_addr) AS peer,datname AS db,state,
                concat_ws(' / ',wait_event_type,wait_event) AS wait,
                floor(extract(epoch FROM now() - CASE WHEN state='active' THEN query_start ELSE state_change END))::bigint AS seconds,
                floor(extract(epoch FROM now() - xact_start))::bigint AS transaction,
                CASE WHEN wait_event_type='Lock' THEN array_to_string(pg_blocking_pids(pid),', ') END AS blockers,
                COUNT(*) OVER() AS matches, COUNT(*) FILTER (WHERE state='active') OVER() AS summary
              FROM pg_stat_activity
              WHERE pid<>pg_backend_pid() AND backend_type='client backend' {active} {db} AND {search}
              ORDER BY (state='active') DESC NULLS LAST,seconds DESC NULLS LAST,pid
              LIMIT {PAGE_SIZE} OFFSET {offset}
            ) t");
        Ok(report(self.rows::<PageRow<Session>>(None, &sql).await?))
    }
}

// Bind a disconnect to a client backend, not just a reusable PID. PostgreSQL's
// state_change also invalidates confirmation if an idle client begins new work.
const POSTGRES_REVISION: &str = "CASE WHEN backend_start IS NOT NULL AND state_change IS NOT NULL
    THEN concat_ws(':',floor(extract(epoch FROM backend_start)*1000000)::bigint,
    floor(extract(epoch FROM state_change)*1000000)::bigint,usesysid,datid) END";
const THREAD_JOIN: &str = "LEFT JOIN performance_schema.threads t
    ON t.PROCESSLIST_ID=p.ID AND t.TYPE='FOREGROUND'";
const MYSQL_REVISION: &str = "CASE WHEN t.THREAD_ID IS NOT NULL AND p.COMMAND IN ('Query','Sleep','Execute')
    AND p.USER NOT IN ('system user','event_scheduler','unauthenticated user')
    THEN CONCAT_WS(':',t.THREAD_ID,HEX(p.USER),HEX(p.HOST),HEX(COALESCE(p.DB,'')),HEX(p.COMMAND)) END";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Disconnect {
    pub id: u64,
    revision: String,
    confirmation: String,
}

impl Disconnect {
    pub(crate) async fn apply(&self, source: &Source) -> Result<()> {
        let id = self.id;
        let revision = &self.revision;
        ensure!(
            id > 0 && self.confirmation == id.to_string(),
            "confirm the session ID"
        );
        ensure!(
            !revision.is_empty()
                && revision.len() <= 4096
                && revision.bytes().all(|v| v.is_ascii_hexdigit() || v == b':'),
            "invalid session identity"
        );
        let sql = match source.engine() {
            "postgres" => format!(
                "SET search_path=pg_catalog;
                SELECT pg_terminate_backend(pid)::int FROM pg_stat_activity
                WHERE pid={id} AND pid<>pg_backend_pid() AND backend_type='client backend'
                AND ({POSTGRES_REVISION})='{revision}';"
            ),
            // Check and execute in one client batch, with automatic reconnect disabled.
            "mysql" => format!(
                "SET @matched=EXISTS(SELECT 1 FROM information_schema.PROCESSLIST p {THREAD_JOIN}
                WHERE p.ID={id} AND p.ID<>CONNECTION_ID() AND ({MYSQL_REVISION})='{revision}');
                SET @cmd=IF(@matched,'KILL CONNECTION {id}','DO 0');
                PREPARE disconnect_client FROM @cmd;
                EXECUTE disconnect_client;
                DEALLOCATE PREPARE disconnect_client;
                SELECT @matched;"
            ),
            _ => anyhow::bail!("unsupported engine"),
        };
        let result = source.batch(None, &sql).await?;
        ensure!(
            result.trim() == "1",
            "session changed or ended, refresh the list"
        );
        Ok(())
    }
}
