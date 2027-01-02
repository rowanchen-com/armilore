use crate::{
    auth::sha256_hex,
    databases::{ProfileCreds, bindings, client, redis, run_mysql, run_psql, validate_sql_ident},
    ops,
    state::AppState,
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::process::Command;

pub(super) async fn stats(p: &ProfileCreds) -> Result<Value> {
    let mut metrics = json!({});
    match p.connection.engine.as_str() {
        "mysql" => {
            let output = run_mysql(p, "SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime','Threads_connected','Questions','Slow_queries','Innodb_buffer_pool_reads','Innodb_buffer_pool_read_requests');").await?;
            for line in output.lines() {
                if let Some((key, value)) = line.split_once('\t') {
                    metrics[key] = json!(value.parse::<u64>()?);
                }
            }
            let uptime = metrics["Uptime"].as_u64().unwrap_or(0);
            let reads = metrics["Innodb_buffer_pool_read_requests"]
                .as_u64()
                .unwrap_or(0);
            if uptime > 0 {
                metrics["QPS"] =
                    json!(metrics["Questions"].as_u64().unwrap_or(0) as f64 / uptime as f64);
            }
            if reads > 0 {
                metrics["buffer_pool_hit_pct"] = json!(
                    100.0
                        * (1.0
                            - metrics["Innodb_buffer_pool_reads"].as_u64().unwrap_or(0) as f64
                                / reads as f64)
                );
            }
        }
        "postgres" => {
            metrics = serde_json::from_str(
                &run_psql(p, "SELECT json_build_object('Uptime',extract(epoch from now()-pg_postmaster_start_time())::bigint,'Connections',sum(numbackends),'Commits',sum(xact_commit),'Rollbacks',sum(xact_rollback)) FROM pg_catalog.pg_stat_database;").await?,
            )?;
        }
        "redis" => return redis::metrics(p).await,
        _ => bail!("unsupported status report"),
    }
    Ok(metrics)
}

pub(super) async fn redis_command(p: &ProfileCreds, db: u16, text: &str) -> Result<Value> {
    ensure!(
        p.connection.engine == "redis"
            && db < 16
            && text.len() <= 1024
            && !text.chars().any(char::is_control),
        "invalid console request"
    );
    let mut parts = text.split_ascii_whitespace();
    let command = parts
        .next()
        .context("missing command")?
        .to_ascii_uppercase();
    let args: Vec<_> = parts.collect();
    let allowed = match command.as_str() {
        "PING" | "DBSIZE" | "TIME" | "LASTSAVE" => args.is_empty(),
        "INFO" => {
            args.is_empty()
                || matches!(
                    args.as_slice(),
                    ["memory"
                        | "stats"
                        | "clients"
                        | "keyspace"
                        | "persistence"
                        | "server"
                        | "cpu"]
                )
        }
        "GET" | "STRLEN" | "TYPE" | "TTL" | "PTTL" | "EXISTS" | "SCARD" | "LLEN" | "ZCARD"
        | "HLEN" => args.len() == 1,
        "HGET" | "ZSCORE" | "SISMEMBER" => args.len() == 2,
        _ => false,
    };
    ensure!(allowed, "unsupported command or arguments");
    let id = p.instance_container().await?;
    let mut cmd = Command::new("docker");
    cmd.env("REDISCLI_AUTH", &p.password)
        .args([
            "exec",
            "-e",
            "REDISCLI_AUTH",
            id,
            "redis-cli",
            "--raw",
            "-n",
            &db.to_string(),
            &command,
        ])
        .args(args);
    let (data, cut) = ops::capture_output(&mut cmd, 10, 65536).await?;
    Ok(json!({"text":String::from_utf8_lossy(&data),"truncated":cut}))
}

pub(super) async fn roles(p: &ProfileCreds) -> Result<Value> {
    ensure!(p.connection.engine == "postgres", "PostgreSQL required");
    let rows=run_psql(p,"SELECT json_build_object('name',rolname,'oid',oid::bigint,'superuser',rolsuper,'createdb',rolcreatedb) FROM pg_catalog.pg_roles WHERE oid>=16384 AND rolcanlogin AND NOT (rolcreaterole OR rolreplication OR rolbypassrls) AND rolname NOT IN (current_user,session_user,'postgres') AND rolname ~ '^[A-Za-z][A-Za-z0-9_]{0,62}$' ORDER BY rolname LIMIT 1024;").await?;
    Ok(Value::Array(
        rows.lines()
            .map(serde_json::from_str)
            .collect::<serde_json::Result<_>>()?,
    ))
}

pub(super) async fn role(
    state: &AppState,
    p: &ProfileCreds,
    user: &str,
    oid: u32,
    superuser: bool,
    createdb: bool,
) -> Result<()> {
    ensure!(
        p.connection.engine == "postgres"
            && validate_sql_ident(user)? == user
            && user.len() <= 63
            && !user.to_ascii_lowercase().starts_with("pg_")
            && oid >= 16384,
        "invalid role"
    );
    let _database = ops::try_lock_resource("database").context("database is busy")?;
    ensure!(
        !bindings::Bindings::for_instance(&state.db, &p.connection, -1)?
            .accounts
            .contains(user),
        "account in use"
    );
    let admin = if superuser {
        "SUPERUSER"
    } else {
        "NOSUPERUSER"
    };
    let create = if createdb { "CREATEDB" } else { "NOCREATEDB" };
    let sql = format!(
        r#"DO $role$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE oid={oid} AND rolname='{user}' AND rolcanlogin
     AND NOT (rolcreaterole OR rolreplication OR rolbypassrls) AND rolname NOT IN (current_user,session_user,'postgres')) THEN
     RAISE EXCEPTION 'role changed';
 END IF;
 ALTER ROLE "{user}" {admin} {create};
END;
$role$;"#
    );
    client::postgres(p, "postgres", &sql, true).await?;
    Ok(())
}

pub(super) async fn hba(p: &ProfileCreds, change: Option<(String, String)>) -> Result<Value> {
    ensure!(p.connection.engine == "postgres", "PostgreSQL required");
    let id = p.instance_container().await?;
    // Only the active PGDATA file can be changed. The staged file is checked
    // with pg_hba_file_rules before the server is asked to reload.
    let exec = |script: &str| {
        let mut cmd = Command::new("docker");
        cmd.args(["exec", "-i", "--user", "postgres", id, "sh", "-ec", script]);
        cmd
    };
    let read = r#"cd "$PGDATA"; test ! -L pg_hba.conf; test -f pg_hba.conf; cat pg_hba.conf"#;
    let (bytes, cut) = ops::capture_output(&mut exec(read), 8, 256 * 1024).await?;
    ensure!(!cut, "configuration too large");
    let current = String::from_utf8(bytes)?;
    let Some((revision, text)) = change else {
        return Ok(json!({"content":current,"revision":sha256_hex(&current)}));
    };
    ensure!(
        revision == sha256_hex(&current)
            && !text.trim().is_empty()
            && text.len() <= 256 * 1024
            && !text.contains('\0'),
        "invalid or changed configuration"
    );
    for line in text.lines() {
        let line = line.split('#').next().unwrap_or_default().trim();
        if line.is_empty() {
            continue;
        }
        ensure!(
            !line.contains('@')
                && matches!(
                    line.split_ascii_whitespace().next(),
                    Some(
                        "local" | "host" | "hostssl" | "hostnossl" | "hostgssenc" | "hostnogssenc"
                    )
                ),
            "include directives are not supported"
        );
    }
    let script = r#"cd "$PGDATA"
test ! -L pg_hba.conf && test -f pg_hba.conf || exit 1
umask 077
next=$(mktemp .pg_hba.XXXXXXXX)
trap 'rm -f -- "$next"' EXIT
cat > "$next"
test "$(sha256sum pg_hba.conf | cut -d' ' -f1)" = "$1"
mv -f -- "$next" pg_hba.conf"#;
    let write = |expected: &str| {
        let mut cmd = exec(script);
        cmd.arg("hba").arg(expected);
        cmd
    };
    client::execute(
        write(&revision),
        "pg_hba",
        Some(&text),
        Duration::from_secs(10),
    )
    .await?;
    let reload = "SELECT CASE WHEN NOT EXISTS (SELECT FROM pg_catalog.pg_hba_file_rules WHERE error IS NOT NULL) THEN pg_catalog.pg_reload_conf() ELSE false END;";
    let accepted = run_psql(p, reload).await.is_ok_and(|s| s.trim() == "t");
    if !accepted {
        client::execute(
            write(&sha256_hex(&text)),
            "pg_hba",
            Some(&current),
            Duration::from_secs(10),
        )
        .await
        .context("pg_hba rollback failed")?;
        bail!("invalid pg_hba.conf, restored previous file");
    }
    Ok(json!({"content":text,"revision":sha256_hex(&text)}))
}

pub(super) async fn slow(p: &ProfileCreds, clear: Option<String>) -> Result<Value> {
    ensure!(p.connection.engine == "mysql", "MySQL protocol required");
    let id = p.instance_container().await?;
    let path = run_mysql(p, "SELECT @@GLOBAL.slow_query_log_file;").await?;
    let raw = path.trim();
    let name = raw
        .strip_prefix("/var/lib/mysql/")
        .or_else(|| raw.strip_prefix("./"))
        .unwrap_or(raw);
    ensure!(
        !name.starts_with('-')
            && name.ends_with(".log")
            && name.contains("slow")
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)),
        "unsupported slow log path"
    );
    ensure!(
        clear.as_ref().is_none_or(|stamp| !stamp.is_empty()
            && stamp.len() < 128
            && stamp
                .bytes()
                .all(|c| c.is_ascii_digit() || b" -+.:".contains(&c))),
        "invalid file revision"
    );
    let mut cmd = Command::new("docker");
    let script = r#"cd /var/lib/mysql
test -f "$1" && test ! -L "$1" && test "$(stat -c %h "$1")" = 1 || exit 1
stamp=$(stat -c '%d:%i:%s:%y' "$1")
if [ -n "$2" ]; then
 test "$stamp" = "$2" || exit 1
 : > "$1"
fi
stat -c '%d:%i:%s:%y' "$1"
tail -c 262144 -- "$1""#;
    cmd.args([
        "exec",
        "--user",
        "mysql",
        id,
        "sh",
        "-ec",
        script,
        "slow",
        name,
        clear.as_deref().unwrap_or_default(),
    ]);
    let (out, cut) = ops::capture_output(&mut cmd, 10, 263168).await?;
    ensure!(!cut, "log preview too large");
    let s = String::from_utf8_lossy(&out);
    let (revision, content) = s.split_once('\n').context("missing log revision")?;
    Ok(json!({"revision":revision,"content":content}))
}
