use crate::auth::{hash_password, sha256_hex};
use crate::config::random_alnum;
use crate::handlers::{ApiError, ApiResult, client_ip, ok_json, ok_value, require_admin};
use crate::state::AppState;
use axum::Json;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

/* ---------------- Terminal WebSocket ---------------- */

pub async fn terminal_ws(
    State(state): State<AppState>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<impl IntoResponse, ApiError> {
    let user = require_admin(&state, &headers)?;
    if !state.full_host_access || user.id==0 || !headers.contains_key("origin"){return Err(ApiError::forbidden("Linux panel session required"));}
    let cwd = state.layout.root.clone();
    Ok(ws.on_upgrade(move |socket| handle_terminal_socket(socket,cwd,state,headers)))
}

async fn handle_terminal_socket(socket: WebSocket, cwd: PathBuf,state: AppState,headers:HeaderMap) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let _ = ws_tx
        .send(Message::Text(
            format!("Armilore Interactive Shell (Rust) — {}\r\n", cwd.display()).into(),
        ))
        .await;

    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoLogo", "-NoProfile"]);
        c
    } else {
        let mut c = Command::new("bash");
        c.arg("-i");
        c
    };

    let Ok(mut child) = cmd
        .kill_on_drop(true)
        .current_dir(&cwd)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
    else {
        let _ = ws_tx.send(Message::Text("Failed to launch shell process.\r\n".into())).await;
        return;
    };

    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel::<String>(128);
    if let Some(out) = stdout {
        let tx = out_tx.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(out).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if tx.send(format!("{line}\r\n")).await.is_err() {
                    break;
                }
            }
        });
    }
    if let Some(err) = stderr {
        let tx = out_tx.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(err).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if tx.send(format!("{line}\r\n")).await.is_err() {
                    break;
                }
            }
        });
    }
    drop(out_tx);

    let mut auth_check=tokio::time::interval(std::time::Duration::from_secs(5));
    loop {
        tokio::select! {
            _ = auth_check.tick()=>{if require_admin(&state,&headers).is_err(){break;}}
            Some(line) = out_rx.recv() => {
                if ws_tx.send(Message::Text(line.into())).await.is_err() {
                    break;
                }
            }
            msg = ws_rx.next() => {
                match msg {
                    Some(Ok(Message::Text(text))) => {
                        if let Some(ref mut sin) = stdin {
                            let _ = sin.write_all(text.as_bytes()).await;
                            let _ = sin.flush().await;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }
    let _ = child.kill().await;
}

/* ---------------- Containers ---------------- */

pub async fn list_containers(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    let output = Command::new("docker")
        .args(["ps", "-a", "--format", "{{json .}}"])
        .output()
        .await;
    match output {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let containers: Vec<serde_json::Value> = stdout
                .lines()
                .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
                .collect();
            ok_value(json!({ "available": true, "containers": containers }))
        }
        _ => ok_value(json!({ "available": false, "containers": [] })),
    }
}

/* ---------------- Schedules ---------------- */

pub async fn list_schedules(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    require_admin(&state,&headers)?;
    let now=Utc::now().timestamp();
    let items=state.db.with_conn(|c|{
        let mut stmt=c.prepare("SELECT s.id,s.name,s.expression,s.action,s.target,s.enabled,s.retain,s.created_at,t.id,t.status,t.created_at,t.output
         FROM schedules s LEFT JOIN tasks t ON t.id=(SELECT max(task_id) FROM schedule_runs WHERE schedule_id=s.id) ORDER BY s.id DESC")?;
        let rows=stmt.query_map([],|r|{
            let expr:String=r.get(2)?;
            let enabled:bool=r.get(5)?;
            let next=if enabled{crate::jobs::Cron::parse(&expr).ok().and_then(|cron|cron.next(now))}else{None};
            Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"expression":expr,"action":r.get::<_,String>(3)?,"target":r.get::<_,String>(4)?,
            "enabled":enabled,"retain":r.get::<_,i64>(6)?,"created_at":r.get::<_,i64>(7)?,"next":next,"last_id":r.get::<_,Option<i64>>(8)?,"last_status":r.get::<_,Option<String>>(9)?,"last_run":r.get::<_,Option<i64>>(10)?,"last_output":r.get::<_,Option<String>>(11)?}))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct SaveScheduleRequest {
    pub id:Option<i64>,
    pub name:String,
    pub expression:String,
    pub action:String,
    #[serde(default)] pub target:String,
    #[serde(default)] pub package:String,
    #[serde(default)] pub retain:i64,
    pub enabled:Option<bool>,
}

pub async fn create_schedule(State(state):State<AppState>, headers:HeaderMap,Json(req):Json<SaveScheduleRequest>)->ApiResult{
    let user=require_admin(&state,&headers)?;
    let now=Utc::now().timestamp();
    let name=req.name.trim();
    let expr=req.expression.trim();
    if name.is_empty()||name.len()>100||!matches!(req.action.as_str(),"backup"|"verify")||!req.package.is_empty()||!req.target.is_empty()||!(0..=365).contains(&req.retain){
        return Err(ApiError::bad_request("Only panel backup and verification schedules are supported"));
    }
    if crate::jobs::Cron::parse(expr).ok().and_then(|c|c.next(now)).is_none(){return Err(ApiError::bad_request("Invalid or unreachable 5-field UTC cron expression"));}
    let enabled=req.enabled.unwrap_or(true);
    let retain=if req.action=="backup"{req.retain}else{0};
    let id=state.db.with_conn(|c|{
        if let Some(id)=req.id{
            let changed=c.execute("UPDATE schedules SET name=?1,expression=?2,action=?3,enabled=?4,retain=?5,active_from=?6,package='',target='' WHERE id=?7",
                params![name,expr,req.action,enabled,retain,now/60+1,id])?;
            anyhow::ensure!(changed==1,"schedule no longer exists");
            Ok(id)
        }else{
            c.execute("INSERT INTO schedules(name,expression,action,enabled,retain,active_from,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![name,expr,req.action,enabled,retain,now/60+1,now])?;
            Ok(c.last_insert_rowid())
        }
    })?;
    state.db.log_operation("schedule",if req.id.is_some(){"update"}else{"create"},name,&user.username,&client_ip(&headers),"success");
    ok_value(json!({"id":id}))
}

pub async fn run_schedule(State(state):State<AppState>,headers:HeaderMap,Path((_entrance,id)):Path<(String,i64)>)->ApiResult{
    let user=require_admin(&state,&headers)?;
    let task=crate::jobs::launch(&state,id,None).map_err(|e|ApiError::bad_request(e.to_string()))?;
    state.db.log_operation("schedule","run",&id.to_string(),&user.username,&client_ip(&headers),"started");
    ok_value(json!({"id":task}))
}

pub async fn delete_schedule(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    state.db.with_conn(|c| {
        c.execute("DELETE FROM schedules WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    state.db.log_operation("schedule", "delete", &id.to_string(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "deleted": id }))
}

/* ---------------- Firewall ---------------- */

pub async fn firewall_status(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    if !state.full_host_access{
        return ok_value(json!({"backend":"unavailable","enabled":false,"rules":[],"reports":[]}));
    }
    let mut reports=Vec::new();
    let mut rules=Vec::new();
    let mut backends=Vec::new();
    for (binary,args) in [
       ("ufw",&["status","numbered"][..]),
       ("firewall-cmd",&["--list-all-zones"][..]),
       ("iptables",&["-w","2","-S"][..]),
       ("ip6tables",&["-w","2","-S"][..]),
       ("nft",&["list","ruleset"][..])
    ]{
       let mut cmd=Command::new(binary);
       cmd.args(args).kill_on_drop(true).env("LC_ALL","C");
       let result=tokio::time::timeout(std::time::Duration::from_secs(3),cmd.output()).await;
       let out=match result{
        Ok(Ok(out)) if out.status.success()=>out,
        Ok(Err(e)) if e.kind()==std::io::ErrorKind::NotFound=>continue,
        _=>{reports.push(json!({"tool":binary,"error":true,"text":""}));continue;}
       };
       let text=String::from_utf8_lossy(&out.stdout[..out.stdout.len().min(256*1024)]);
       let active=match binary {
        "ufw"=>text.starts_with("Status: active"),
        "firewall-cmd"=>true,
        "nft"=>text.contains("hook input")||text.contains("hook forward"),
        _=>text.lines().any(|l|l.starts_with("-A ")||l.ends_with(" DROP"))
       };
       if active{backends.push(binary);}
       if binary=="iptables"||binary=="ip6tables"{
         for line in text.lines().filter(|l|l.starts_with("-A INPUT ")).take(500){
            let tokens:Vec<_>=line.split_whitespace().collect();
            let value=|key:&str|tokens.windows(2).find(|pair|pair[0]==key).map(|p|p[1]);
            rules.push(json!({"port":format!("{}/{}",value("--dport").or_else(||value("--dports")).unwrap_or("*"),value("-p").unwrap_or("*")),"action":value("-j").unwrap_or("—"),"source":value("-s").unwrap_or("*"),"comment":binary}));
         }
       }
       reports.push(json!({"tool":binary,"text":text,"error":false,"truncated":out.stdout.len()>256*1024}));
    }
    ok_value(json!({"backend":backends.join(" · "),"enabled":!backends.is_empty(),"rules":rules,"reports":reports}))
}

/* ---------------- Nodes ---------------- */

pub async fn list_nodes(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, group_name, host, port, ssh_user, endpoint, created_at
             FROM host_nodes ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "group": r.get::<_, String>(2)?,
                "host": r.get::<_, String>(3)?,
                "port": r.get::<_, i64>(4)?,
                "ssh_user": r.get::<_, String>(5)?,
                "endpoint": r.get::<_, String>(6)?,
                "created_at": r.get::<_, i64>(7)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateNodeRequest {
    pub name: String,
    #[serde(default)]
    pub group: String,
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: i64,
    #[serde(default = "default_ssh_user")]
    pub ssh_user: String,
    #[serde(default)]
    pub endpoint: String,
}

fn default_ssh_port() -> i64 {
    22
}
fn default_ssh_user() -> String {
    "root".into()
}

pub async fn create_node(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateNodeRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    if req.name.trim().is_empty() || req.host.trim().is_empty() {
        return Err(ApiError::bad_request("name and host required"));
    }
    let now = Utc::now().timestamp();
    let id = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO host_nodes (name, group_name, host, port, ssh_user, endpoint, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![req.name.trim(), req.group.trim(), req.host.trim(), req.port, req.ssh_user.trim(), req.endpoint.trim(), now],
        )?;
        Ok(c.last_insert_rowid())
    })?;
    state.db.log_operation("node", "create", req.name.trim(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "id": id }))
}

pub async fn delete_node(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    state.db.with_conn(|c| {
        c.execute("DELETE FROM host_nodes WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    state.db.log_operation("node", "delete", &id.to_string(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "deleted": id }))
}

/* ---------------- Backups ---------------- */

pub async fn list_backups(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    require_admin(&state,&headers)?;
    let mut items = Vec::new();
    if let Ok(rd) = fs::read_dir(&state.layout.backup_dir) {
        for entry in rd.flatten() {
            if let Ok(meta) = entry.metadata() {
                if !meta.is_file()||!crate::jobs::valid_name(&entry.file_name().to_string_lossy()){continue}
                let modified = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);
                items.push(json!({
                    "name": entry.file_name().to_string_lossy(),
                    "size": meta.len(),
                    "modified": modified
                }));
            }
        }
    }
    items.sort_by_key(|v|std::cmp::Reverse(v["modified"].as_i64()));
    ok_value(json!({
        "dir": state.layout.backup_dir.to_string_lossy(),
        "items": items
    }))
}

pub async fn create_backup(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let result=crate::jobs::backup(state.clone(),0,0).await;
    state.db.log_operation("backup","create",result.as_deref().unwrap_or("panel"),&user.username,&client_ip(&headers),if result.is_ok(){"success"}else{"failed"});
    ok_value(json!({"name":result?}))
}

pub async fn verify_backup(State(state):State<AppState>,headers:HeaderMap,Path((_entrance,name)):Path<(String,String)>)->ApiResult{
    let user=require_admin(&state,&headers)?;
    let copy=state.clone();
    let file=name.clone();
    let result=tokio::task::spawn_blocking(move||crate::jobs::verify(&copy,&file)).await.map_err(|e|ApiError::internal(e.to_string()))?;
    state.db.log_operation("backup","verify",&name,&user.username,&client_ip(&headers),if result.is_ok(){"success"}else{"failed"});
    ok_value(json!({"sha256":result?}))
}

/* ---------------- Logs ---------------- */

pub async fn list_operation_logs(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, resource, action, target, actor, auth_type, client_ip, status, created_at
             FROM operation_logs ORDER BY id DESC LIMIT 120",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "resource": r.get::<_, String>(1)?,
                "action": r.get::<_, String>(2)?,
                "target": r.get::<_, String>(3)?,
                "actor": r.get::<_, String>(4)?,
                "auth_type": r.get::<_, String>(5)?,
                "client_ip": r.get::<_, String>(6)?,
                "status": r.get::<_, String>(7)?,
                "created_at": r.get::<_, i64>(8)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

/* ---------------- Database Profiles ---------------- */

pub async fn list_db_profiles(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT name, engine, host, port, username, created_at FROM database_profiles ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "name": r.get::<_, String>(0)?,
                "engine": r.get::<_, String>(1)?,
                "host": r.get::<_, String>(2)?,
                "port": r.get::<_, i64>(3)?,
                "username": r.get::<_, String>(4)?,
                "created_at": r.get::<_, i64>(5)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct SaveDbProfileRequest {
    pub name: String,
    pub engine: String,
    pub host: String,
    pub port: i64,
    pub username: String,
    #[serde(default)]
    pub password: String,
}

pub async fn save_db_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<SaveDbProfileRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    if req.name.trim().is_empty() || req.host.trim().is_empty() {
        return Err(ApiError::bad_request("name and host required"));
    }
    let now = Utc::now().timestamp();
    state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO database_profiles (name, engine, host, port, username, password, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(name) DO UPDATE SET engine=excluded.engine, host=excluded.host, port=excluded.port, username=excluded.username, password=excluded.password",
            params![req.name.trim(), req.engine.trim(), req.host.trim(), req.port, req.username.trim(), req.password, now],
        )?;
        Ok(())
    })?;
    state.db.log_operation("database", "save_profile", req.name.trim(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "saved": true }))
}

pub async fn delete_db_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, name)): Path<(String, String)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    state.db.with_conn(|c| {
        c.execute("DELETE FROM database_profiles WHERE name = ?1", params![name])?;
        Ok(())
    })?;
    state.db.log_operation("database", "delete_profile", &name, &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "deleted": name }))
}

/* ---------------- Members & API Tokens ---------------- */

pub async fn list_members(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, username, role, enabled, mfa_enabled, created_at FROM users ORDER BY id ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "username": r.get::<_, String>(1)?,
                "role": r.get::<_, String>(2)?,
                "enabled": r.get::<_, i64>(3)? != 0,
                "mfa_enabled": r.get::<_, i64>(4)? != 0,
                "created_at": r.get::<_, i64>(5)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateMemberRequest {
    pub username: String,
    pub password: String,
    #[serde(default = "default_role")]
    pub role: String,
}

fn default_role() -> String {
    "operator".into()
}

pub async fn create_member(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateMemberRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    if req.username.trim().len() < 3 || req.password.len() < 8 {
        return Err(ApiError::bad_request("username (>=3) and password (>=8) required"));
    }
    let role = match req.role.as_str() {
        "admin" | "operator" | "viewer" => req.role.as_str(),
        _ => "viewer",
    };
    let hash = hash_password(&req.password)?;
    let now = Utc::now().timestamp();
    let id = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO users (username, password_hash, role, enabled, created_at, updated_at)
             VALUES (?1, ?2, ?3, 1, ?4, ?4)",
            params![req.username.trim(), hash, role, now],
        )?;
        Ok(c.last_insert_rowid())
    })?;
    state.db.log_operation("member", "create", req.username.trim(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "id": id }))
}

pub async fn delete_member(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    if user.id==0 || user.id == id {
        return Err(ApiError::bad_request("cannot delete your own account"));
    }
    state.db.with_conn(|c| {
        let tx=c.unchecked_transaction()?;
        tx.execute("DELETE FROM mcp_keys WHERE member_id=?1",[id])?;
        tx.execute("DELETE FROM users WHERE id = ?1", params![id])?;
        tx.commit()?;
        Ok(())
    })?;
    state.db.log_operation("member", "delete", &id.to_string(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "deleted": id }))
}

pub async fn list_api_tokens(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT id, name, scope, last_used_at, created_at FROM api_tokens ORDER BY id DESC")?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "scope": r.get::<_, String>(2)?,
                "last_used_at": r.get::<_, Option<i64>>(3)?,
                "created_at": r.get::<_, i64>(4)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateTokenRequest {
    pub name: String,
    #[serde(default = "default_scope")]
    pub scope: String,
}

fn default_scope() -> String {
    "read".into()
}

pub async fn create_api_token(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateTokenRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    if req.name.trim().is_empty() {
        return Err(ApiError::bad_request("token name required"));
    }
    if !matches!(req.scope.as_str(),"read"|"admin") || user.id==0{return Err(ApiError::bad_request("invalid token scope or session"));}
    let raw_token = format!("arm_{}", random_alnum(36));
    let hash = sha256_hex(&raw_token);
    let now = Utc::now().timestamp();
    let id = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO api_tokens (name, scope, token_hash, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![req.name.trim(), req.scope.trim(), hash, now],
        )?;
        Ok(c.last_insert_rowid())
    })?;
    state.db.log_operation("token", "create", req.name.trim(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "id": id, "token": raw_token }))
}

pub async fn delete_api_token(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    state.db.with_conn(|c| {
        c.execute("DELETE FROM api_tokens WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    state.db.log_operation("token", "delete", &id.to_string(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "deleted": id }))
}

/* ---------------- MCP Gateway ---------------- */

const MCP_TOOLS: &[(&str, &str, &str)] = &[
    ("armilore.overview", "read", "Get host metrics, CPU, memory, disks and panel summary"),
    ("armilore.apps.list", "read", "List app store packages and installation status"),
    ("armilore.websites.list", "read", "List configured websites and upstream targets"),
    ("armilore.tasks.list", "read", "Inspect recent panel jobs and command output"),
    ("armilore.logs.list", "read", "Read recent audit and operation logs"),
    ("armilore.apps.action", "write", "Execute lifecycle actions on installed packages"),
];

pub async fn mcp_status(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    let enabled = state.db.get_setting("mcp_enabled")?.as_deref() == Some("true");
    let keys = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, member_id, tools_json, enabled, expires_at, last_used_at, created_at
             FROM mcp_keys ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let tools_raw: String = r.get(3)?;
            let tools: Vec<String> = serde_json::from_str(&tools_raw).unwrap_or_default();
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "member_id": r.get::<_, i64>(2)?,
                "tools": tools,
                "enabled": r.get::<_, i64>(4)? != 0,
                "expires_at": r.get::<_, i64>(5)?,
                "last_used_at": r.get::<_, Option<i64>>(6)?,
                "created_at": r.get::<_, i64>(7)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    let history = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, key_name, actor, tool, status, client_ip, duration_ms, created_at
             FROM mcp_logs ORDER BY id DESC LIMIT 50",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "key_name": r.get::<_, String>(1)?,
                "actor": r.get::<_, String>(2)?,
                "tool": r.get::<_, String>(3)?,
                "status": r.get::<_, String>(4)?,
                "client_ip": r.get::<_, String>(5)?,
                "duration_ms": r.get::<_, i64>(6)?,
                "created_at": r.get::<_, i64>(7)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;

    let tools: Vec<_> = MCP_TOOLS
        .iter()
        .map(|(name, scope, desc)| json!({ "name": name, "scope": scope, "description": desc }))
        .collect();

    ok_value(json!({
        "enabled": enabled,
        "endpoint": format!("/{}/api/v1/mcp/rpc", state.entrance()),
        "tools": tools,
        "keys": keys,
        "history": history
    }))
}

#[derive(Deserialize)]
pub struct ToggleMcpRequest {
    pub enabled: bool,
}

pub async fn mcp_toggle(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<ToggleMcpRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    state.db.set_setting("mcp_enabled", if req.enabled { "true" } else { "false" })?;
    state.db.log_operation("mcp", "toggle", if req.enabled { "on" } else { "off" }, &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "enabled": req.enabled }))
}

#[derive(Deserialize)]
pub struct CreateMcpKeyRequest {
    pub name: String,
    #[serde(default)]
    pub tools: Vec<String>,
    #[serde(default = "default_days")]
    pub ttl_days: i64,
}

fn default_days() -> i64 {
    90
}

pub async fn create_mcp_key(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateMcpKeyRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    if req.name.trim().is_empty() {
        return Err(ApiError::bad_request("key name required"));
    }
    let raw_key = format!("amcp_{}", random_alnum(36));
    let hash = sha256_hex(&raw_key);
    let now = Utc::now().timestamp();
    let exp = now + req.ttl_days.clamp(1, 3650) * 86400;
    let tools_json = serde_json::to_string(&req.tools).unwrap_or_else(|_| "[]".into());
    let id = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO mcp_keys (name, member_id, token_hash, tools_json, enabled, expires_at, created_at)
             VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6)",
            params![req.name.trim(), user.id, hash, tools_json, exp, now],
        )?;
        Ok(c.last_insert_rowid())
    })?;
    state.db.log_operation("mcp", "create_key", req.name.trim(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "id": id, "token": raw_key }))
}

pub async fn delete_mcp_key(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    state.db.with_conn(|c| {
        c.execute("DELETE FROM mcp_keys WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    state.db.log_operation("mcp", "delete_key", &id.to_string(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "deleted": id }))
}
