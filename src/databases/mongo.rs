//! Use the installed database tools. Only constant scripts go on argv, all
//! user data (including credentials) goes through stdin, never an eval string.
mod archives;
use super::{ProfileCreds, console::Server, validate_sql_ident};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{process::Stdio, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub(super) const WRAPPER: &str = r#"umask 077
cfg=$(mktemp /tmp/armilore-db.XXXXXXXX)
trap 'rm -f -- "$cfg"' EXIT
IFS= read -r line
printf '%s\n' "$line" > "$cfg"
tool=$1
shift
"$tool" --config="$cfg" "$@""#;

const SCRIPT: &str = r#"
const req = JSON.parse(require("fs").readFileSync(0, "utf8"))
const client = new Mongo(req.address)
const admin = client.getDB("admin")
if (req.username) {
    const auth = admin.auth(req.username,req.password)
    if (auth !== 1 && auth?.ok !== 1) quit(2)
}
const run = (db,command) => {
    const response = db.runCommand(command)
    if (response.ok !== 1 || response.writeConcernError) quit(3)
    return response
}
const owner = req.database ? client.getDB(req.database) : admin
const users = db => run(db,{usersInfo:1,showCredentials:false}).users.map(u=>({user:u.user,roles:u.roles}))
let result=true
switch(req.action) {
    case "ping":run(admin,{ping:1});break
    case "admin":run(admin,{updateUser:req.username,pwd:req.next});break
    case "list":{
        const databases=run(admin,{listDatabases:1,authorizedDatabases:true}).databases
            .filter(d=>!["admin","local","config"].includes(d.name))
        result=databases.map(d=>({name:d.name,bytes:d.sizeOnDisk}))
        break
    }
    case "users":result=users(owner);break
    case "create":{
        if(run(admin,{listDatabases:1,nameOnly:true,filter:{name:req.database}}).databases.length) quit(4)
        run(owner,{create:"data"})
        break
    }
    case "add":run(owner,{createUser:req.user,pwd:req.next,roles:[{role:req.role,db:req.database}]});break
    case "password":run(owner,{updateUser:req.user,pwd:req.next});break
    case "role":{
        const current=users(owner).find(u=>u.user===req.user)
        if (!current || current.roles.length!==1 || current.roles[0].db!==req.database ||
            current.roles[0].role!==req.previous) quit(5)
        run(owner,{updateUser:req.user,roles:[{role:req.role,db:req.database}]})
        break
    }
    default:quit(6)
}
print(JSON.stringify(result))
"#;

async fn execute(p: &ProfileCreds, mut req: Value) -> Result<Value> {
    let (mut command, host, port) = p.mongo_command("mongosh").await?;
    let host = if host.contains(':') {
        format!("[{host}]")
    } else {
        host
    };
    req["address"] = json!(format!(
        "mongodb://{host}:{port}/?directConnection=true&serverSelectionTimeoutMS=5000"
    ));
    req["username"] = json!(p.connection.username);
    req["password"] = json!(p.password);
    let mut child = command
        .args(["--nodb", "--quiet", "--norc", "--eval", SCRIPT])
        .env("MONGOSH_DISABLE_TELEMETRY", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    tokio::time::timeout(Duration::from_secs(30), async {
        let mut stdin = child.stdin.take().context("missing client input")?;
        let mut out = child
            .stdout
            .take()
            .context("missing client output")?
            .take(2 * 1024 * 1024 + 1);
        let mut data = Vec::new();
        stdin.write_all(req.to_string().as_bytes()).await?;
        drop(stdin);
        out.read_to_end(&mut data).await?;
        ensure!(data.len() <= 2 * 1024 * 1024, "MongoDB inventory too large");
        ensure!(
            child.wait().await?.success(),
            "MongoDB refused the operation or the target changed"
        );
        serde_json::from_slice(&data).context("invalid MongoDB response")
    })
    .await
    .context("MongoDB request timed out")?
}

pub(super) async fn probe(p: &ProfileCreds) -> Result<()> {
    execute(p, json!({"action":"ping"})).await?;
    Ok(())
}
pub(super) async fn password(p: &ProfileCreds, next: &str) -> Result<()> {
    execute(p, json!({"action":"admin","next":next})).await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    kind: String,
    #[serde(default)]
    database: String,
    #[serde(default)]
    user: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    role: String,
    #[serde(default)]
    previous: String,
    #[serde(default)]
    archive: String,
    #[serde(default)]
    confirmation: String,
}
impl Change {
    pub(super) fn audit(&self) -> &'static str {
        match self.kind.as_str() {
            "create" => "mongo.create",
            "add" => "mongo.add_user",
            "role" => "mongo.role",
            "password" => "mongo.password",
            "backup" => "mongo.dump",
            "restore" => "mongo.restore",
            _ => "mongo.inventory",
        }
    }
    pub(super) async fn run(self, state: &AppState, server: &Server) -> Result<Value> {
        let p = &server.p;
        ensure!(
            p.connection.engine == "mongodb",
            "MongoDB connection required"
        );
        let kind = self.kind.as_str();
        if kind == "list" {
            let databases = execute(p, json!({"action":"list"})).await?;
            return Ok(json!({"databases":databases,"archives":archives::list(state,server)?}));
        }
        let db = self.database.as_str();
        ensure!(
            !db.is_empty()
                && db.len() <= 63
                && db
                    .bytes()
                    .all(|v| v.is_ascii_alphanumeric() || b"_-".contains(&v))
                && !matches!(
                    db.to_ascii_lowercase().as_str(),
                    "admin" | "config" | "local"
                ),
            "invalid user database"
        );
        if matches!(kind, "backup" | "restore") {
            if kind == "restore" {
                ensure!(self.confirmation == db, "confirm database name");
                archives::restore(state, server, db, &self.archive).await?;
            } else {
                archives::dump(state, server, db).await?;
            }
            return Ok(json!(true));
        }
        ensure!(
            matches!(kind, "users" | "create" | "role" | "password" | "add"),
            "unknown action"
        );
        if matches!(kind, "role" | "password" | "add") {
            ensure!(
                validate_sql_ident(&self.user)? == self.user,
                "invalid username"
            );
            if kind != "role" {
                ensure!(
                    (12..=128).contains(&self.password.len())
                        && !self.password.chars().any(char::is_control),
                    "invalid password"
                );
            }
            if kind != "password" {
                ensure!(
                    matches!(
                        self.role.as_str(),
                        "read" | "readWrite" | "dbAdmin" | "dbOwner"
                    ),
                    "invalid MongoDB role"
                );
            }
        }
        execute(p, json!({"action":kind,"database":db,"user":self.user,"next":self.password,"role":self.role,"previous":self.previous})).await
    }
}
