//! Remote Node Agent (`armilore agent`): serves an mTLS-authenticated HTTPS RPC endpoint
//! (`POST /agent/v1/rpc`) verified by BOTH client X.509 certificate AND SHA-256 bearer token.

use crate::auth::sha256_hex;
use crate::config::Layout;
use crate::distro;
use anyhow::{Context, Result, ensure};
use axum::extract::DefaultBodyLimit;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::post;
use axum::{Json, Router};
use chrono::Utc;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder as HyperBuilder;
use hyper_util::service::TowerToHyperService;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::server::WebPkiClientVerifier;
use rustls::{RootCertStore, ServerConfig};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::BufReader;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use sysinfo::{Disks, System};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;

#[derive(Clone)]
pub struct AgentState {
    pub token_hash: String,
    layout: Arc<Layout>,
    listen_port: u16,
    allow_terminal: bool,
}

#[derive(Deserialize)]
pub struct AgentRpcRequest {
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

pub fn build_mtls_acceptor(
    ca_pem: &str,
    server_cert_pem: &str,
    server_key_pem: &str,
) -> Result<TlsAcceptor> {
    let mut ca_reader = BufReader::new(ca_pem.as_bytes());
    let mut roots = RootCertStore::empty();
    for cert in rustls_pemfile::certs(&mut ca_reader) {
        roots.add(cert.context("invalid agent CA cert")?)?;
    }
    let provider = Arc::new(crate::tls::crypto_provider());
    let verifier = WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider.clone())
        .build()
        .context("build mTLS client verifier")?;

    let mut cert_reader = BufReader::new(server_cert_pem.as_bytes());
    let certs: Vec<CertificateDer<'static>> = rustls_pemfile::certs(&mut cert_reader)
        .collect::<std::result::Result<_, _>>()
        .context("invalid agent server cert")?;
    ensure!(!certs.is_empty(), "empty server cert");

    let mut key_reader = BufReader::new(server_key_pem.as_bytes());
    let key: PrivateKeyDer<'static> = rustls_pemfile::private_key(&mut key_reader)
        .context("invalid agent server key")?
        .context("missing agent server key")?;

    let mut cfg = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .context("configure mTLS protocol versions")?
        .with_client_cert_verifier(verifier)
        .with_single_cert(certs, key)
        .context("configure mTLS server")?;
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(TlsAcceptor::from(Arc::new(cfg)))
}

fn collect_quick_telemetry() -> Value {
    let mut sys = System::new();
    sys.refresh_cpu_usage();
    std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL);
    sys.refresh_cpu_usage();
    sys.refresh_memory();
    let load = System::load_average();
    let disks = Disks::new_with_refreshed_list();
    let disk_list: Vec<Value> = disks
        .iter()
        .take(6)
        .map(|d| {
            let total = d.total_space();
            let free = d.available_space();
            let used = total.saturating_sub(free);
            let pct = if total > 0 {
                (used as f64 / total as f64) * 100.0
            } else {
                0.0
            };
            json!({
                "mount": d.mount_point().to_string_lossy(),
                "total": total,
                "used": used,
                "percent": (pct * 100.0).round() / 100.0
            })
        })
        .collect();
    json!({
        "hostname": System::host_name().unwrap_or_default(),
        "os": System::long_os_version().unwrap_or_else(|| std::env::consts::OS.into()),
        "kernel": System::kernel_version().unwrap_or_default(),
        "arch": std::env::consts::ARCH,
        "uptime": System::uptime(),
        "cpu_cores": sys.cpus().len(),
        "cpu_usage": (f64::from(sys.global_cpu_usage()) * 100.0).round() / 100.0,
        "memory_total": sys.total_memory(),
        "memory_used": sys.used_memory(),
        "load1": (load.one * 100.0).round() / 100.0,
        "load5": (load.five * 100.0).round() / 100.0,
        "load15": (load.fifteen * 100.0).round() / 100.0,
        "disks": disk_list
    })
}

fn list_directory(layout: &Layout, dir: &str, offset: usize) -> Result<Value> {
    let path = Path::new(dir);
    ensure!(
        path.is_absolute() && dir.len() <= 4096 && !dir.chars().any(char::is_control),
        "invalid directory path"
    );
    let path = path.canonicalize().context("cannot resolve directory")?;
    ensure!(offset <= 1_000_000, "directory is too large to paginate");
    let mut entries = Vec::new();
    let mut more = false;
    for (index, item) in std::fs::read_dir(&path)?.skip(offset).take(201).enumerate() {
        if index == 200 {
            more = true;
            break;
        }
        let item = item?;
        let meta = item.metadata()?;
        let Some(name) = item.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        let modified = meta
            .modified()
            .ok()
            .and_then(|d| d.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs());
        entries.push(json!({"name":name,"is_dir":meta.is_dir(),"symlink":meta.is_symlink(),"size":meta.len(),"modified":modified}));
    }

    let editable = cfg!(target_os = "linux")
        && path.starts_with(&layout.sites_dir)
        && !layout.sites_dir.is_symlink();
    Ok(
        json!({"path":path,"entries":entries,"more":more,"offset":offset,"editable":editable,"sites_dir":layout.sites_dir}),
    )
}

async fn report(tool: &str, args: &[&str]) -> Result<String> {
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    let mut child = tokio::process::Command::new(tool)
        .args(args)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    tokio::time::timeout(std::time::Duration::from_secs(6), async move {
        let mut buf = Vec::new();
        let output = child.stdout.take().context("missing report output")?;
        output.take(1024 * 1024 + 1).read_to_end(&mut buf).await?;
        ensure!(buf.len() <= 1024 * 1024, "report exceeds 1 MiB");
        ensure!(child.wait().await?.success(), "{tool} returned an error");
        Ok(String::from_utf8_lossy(&buf).into_owned())
    })
    .await
    .context("remote report timed out")?
}

async fn service_list() -> Result<Value> {
    let output = report(
        "systemctl",
        &[
            "list-units",
            "--type=service",
            "--all",
            "--no-legend",
            "--plain",
            "--no-pager",
            "--full",
        ],
    )
    .await?;
    let services:Vec<Value>=output.lines().filter_map(|line|{
        let mut parts=line.split_whitespace();
        let unit=parts.next()?;
        if !unit.ends_with(".service") || parts.next()? != "loaded"{return None;}
        let status=parts.next()?;
        let sub=parts.next()?;
        Some(json!({"unit":unit,"status":status,"state":sub,"description":parts.collect::<Vec<_>>().join(" ")}))
    }).collect();
    Ok(json!({"services":services}))
}

async fn firewall_reports() -> Result<Value> {
    let (ufw, firewalld, ipv4, ipv6, nft) = tokio::join!(
        report("ufw", &["status", "numbered"]),
        report("firewall-cmd", &["--list-all-zones"]),
        report("iptables", &["-w", "2", "-S"]),
        report("ip6tables", &["-w", "2", "-S"]),
        report("nft", &["list", "ruleset"])
    );
    let mut reports = Vec::new();
    for (tool, result) in [
        ("ufw", ufw),
        ("firewall-cmd", firewalld),
        ("iptables", ipv4),
        ("ip6tables", ipv6),
        ("nft", nft),
    ] {
        match result {
            Ok(value) => reports.push(json!({"tool":tool,"ok":true,"output":value})),
            Err(error) => reports.push(json!({"tool":tool,"ok":false,"output":error.to_string()})),
        }
    }
    Ok(json!({"reports":reports}))
}

async fn control(tool: &str, args: &[&str]) -> Result<std::process::Output> {
    let mut command = tokio::process::Command::new(tool);
    command.args(args).kill_on_drop(true);
    tokio::time::timeout(std::time::Duration::from_secs(60), command.output())
        .await
        .context("remote command timed out; refresh the service state before retrying")?
        .with_context(|| format!("{tool} unavailable"))
}

async fn mutation_lock(resource: &str) -> Result<tokio::sync::OwnedMutexGuard<()>> {
    tokio::time::timeout(
        std::time::Duration::from_secs(3),
        crate::ops::lock_resource(resource),
    )
    .await
    .context("another operation is running; refresh before retrying")
}

async fn compose_change(layout: &Layout, params: Value) -> Result<Value> {
    ensure!(cfg!(target_os = "linux"), "Compose mutations require Linux");
    let req: crate::docker::Action = serde_json::from_value(params)?;
    ensure!(
        req.action.starts_with("compose."),
        "expected a Compose operation"
    );
    let args = req.validate()?;
    let _guard = mutation_lock("docker").await?;
    ensure!(
        !layout.docker_dir.is_symlink(),
        "unexpected Docker directory symlink"
    );
    let base = layout.docker_dir.join("compose");
    let output = req.execute(&base, &args).await.map_err(|err| {
        if err.to_string().starts_with("Docker ") {
            anyhow::anyhow!(
                "{} failed. Check the remote project and Docker daemon.",
                req.action
            )
        } else {
            err
        }
    })?;
    Ok(json!({"output":output}))
}

async fn handle_rpc(
    State(state): State<AgentState>,
    headers: HeaderMap,
    Json(req): Json<AgentRpcRequest>,
) -> impl IntoResponse {
    let raw_auth = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let token = raw_auth
        .strip_prefix("Bearer ")
        .or_else(|| raw_auth.strip_prefix("bearer "))
        .map(str::trim)
        .unwrap_or_default();
    if token.is_empty() || sha256_hex(token) != state.token_hash {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "ok": false, "error": "invalid agent bearer token" })),
        );
    }

    let result: Result<Value> = match req.method.as_str() {
        "ping" => Ok(json!({
            "pong": true,
            "terminal":state.allow_terminal,
            "version": env!("CARGO_PKG_VERSION"),
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "time": Utc::now().timestamp()
        })),
        "telemetry" => tokio::task::spawn_blocking(collect_quick_telemetry)
            .await
            .map_err(anyhow::Error::from),
        "distro" => serde_json::to_value(distro::detect()).map_err(anyhow::Error::from),
        "docker.list" => {
            let kind = req.params["kind"].as_str().unwrap_or("containers");
            let base = state.layout.docker_dir.join("compose");
            match crate::docker::list(kind, &base).await {
                Ok(items) => Ok(
                    json!({ "available": true, "items": items, "compose_manage":cfg!(target_os="linux"),"terminal":state.allow_terminal }),
                ),
                Err(e) => Ok(json!({ "available": false, "items": [], "error": e.to_string() })),
            }
        }
        "docker.detail" if state.layout.docker_dir.is_symlink() => {
            Err(anyhow::anyhow!("unexpected Docker directory symlink"))
        }
        "docker.detail" => {
            let kind = req.params["kind"].as_str().unwrap_or("");
            let target = req.params["target"].as_str().unwrap_or("");
            let tail = req.params["tail"].as_u64().unwrap_or(200).clamp(1, 2000) as u16;
            if matches!(
                kind,
                "inspect" | "logs" | "stats" | "network" | "volume" | "compose" | "compose_logs"
            ) {
                crate::docker::detail(kind, target, &state.layout.docker_dir.join("compose"), tail)
                    .await
            } else {
                Err(anyhow::anyhow!("unsupported Docker detail"))
            }
        }
        "files.list" => {
            let dir = req.params["path"].as_str().unwrap_or("/").to_owned();
            let offset = req.params["offset"].as_u64().unwrap_or(0).min(1_000_001) as usize;
            let layout = state.layout.clone();
            tokio::task::spawn_blocking(move || list_directory(&layout, &dir, offset))
                .await
                .unwrap_or_else(|e| Err(e.into()))
        }
        "files.read" | "files.save" | "files.restore" | "files.create" | "files.mkdir" => {
            let layout = state.layout.clone();
            let method = req.method.clone();
            let Ok(guard) = mutation_lock("managed-site-files").await else {
                return (
                    StatusCode::CONFLICT,
                    Json(json!({"ok":false,"error":"file manager busy, refresh before retrying"})),
                );
            };
            tokio::task::spawn_blocking(move || {
                let _guard = guard;
                super::files::handle(&layout, &method, &req.params)
            })
            .await
            .unwrap_or_else(|e| Err(e.into()))
        }
        "docker.compose" => {
            let root = state.layout.clone();
            tokio::spawn(async move { compose_change(&root, req.params).await })
                .await
                .unwrap_or_else(|e| Err(e.into()))
        }
        "docker.action" => {
            let act = req.params["action"].as_str().unwrap_or("");
            let target = req.params["target"].as_str().unwrap_or("");
            if !matches!(act, "start" | "stop" | "restart") || !crate::docker::valid_name(target) {
                Err(anyhow::anyhow!(
                    "docker.action requires action (start/stop/restart) and valid container target"
                ))
            } else {
                let out = async {
                    let _lease = mutation_lock("docker").await?;
                    control("docker", &[act, "--", target]).await
                }
                .await;
                match out {
                    Ok(o) if o.status.success() => Ok(json!({
                        "action": act,
                        "target": target,
                        "output": String::from_utf8_lossy(&o.stdout).trim()
                    })),
                    Ok(o) => Err(anyhow::anyhow!(
                        "docker {act} failed: {}",
                        String::from_utf8_lossy(&o.stderr).trim()
                    )),
                    Err(e) => Err(e),
                }
            }
        }
        "service.control" => {
            let unit = req.params["unit"].as_str().unwrap_or("").trim();
            let act = req.params["action"].as_str().unwrap_or("").trim();
            if unit.is_empty()
                || unit.starts_with('-')
                || unit.len() > 255
                || !unit
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'@'))
                || !matches!(act, "start" | "stop" | "restart" | "reload" | "status")
            {
                Err(anyhow::anyhow!(
                    "service.control requires valid unit and action (start/stop/restart/reload/status)"
                ))
            } else {
                let arg = if act == "status" { "is-active" } else { act };
                let out = async {
                    let _guard =
                        mutation_lock(&format!("service:{}", unit.trim_end_matches(".service")))
                            .await?;
                    control("systemctl", &[arg, "--", unit]).await
                }
                .await;
                match out {
                    Ok(o) if !o.status.success() && act != "status" => Err(anyhow::anyhow!(
                        "systemctl {act} failed: {}",
                        String::from_utf8_lossy(&o.stderr).trim()
                    )),
                    Ok(o) => Ok(json!({
                        "unit": unit,
                        "action": act,
                        "ok": o.status.success(),
                        "stdout": String::from_utf8_lossy(&o.stdout).trim(),
                        "stderr": String::from_utf8_lossy(&o.stderr).trim()
                    })),
                    Err(e) => Err(e),
                }
            }
        }
        "services.scan" => service_list().await,
        "firewall.status" => {
            let (reports, managed) = tokio::join!(
                firewall_reports(),
                crate::http::agent_firewall::status(&state.layout)
            );
            reports.map(|mut data| {
                match managed {
                    Ok(value) => data["managed"] = value,
                    Err(e) => data["ledger_error"] = json!(e.to_string()),
                }
                data
            })
        }
        "firewall.create" | "firewall.delete" | "firewall.restore" | "firewall.forget" => {
            let method = req.method.clone();
            tokio::spawn(async move {
                crate::http::agent_firewall::change(
                    &state.layout,
                    state.listen_port,
                    &method,
                    req.params,
                )
                .await
            })
            .await
            .unwrap_or_else(|e| Err(e.into()))
        }
        "logs.tail" => {
            let unit = req.params["unit"].as_str().unwrap_or("armilore").trim();
            let lines = req.params["lines"].as_u64().unwrap_or(80).clamp(10, 500);
            if unit.is_empty()
                || unit.starts_with('-')
                || unit.len() > 255
                || !unit
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'@'))
            {
                Err(anyhow::anyhow!("invalid journal unit name"))
            } else {
                let out = report(
                    "journalctl",
                    &["-u", unit, "-n", &lines.to_string(), "--no-pager"],
                )
                .await;
                match out {
                    Ok(o) => Ok(json!({
                        "unit": unit,
                        "lines": o.lines()
                            .map(str::to_string)
                            .collect::<Vec<_>>()
                    })),
                    Err(e) => Err(anyhow::anyhow!("journalctl unavailable: {e}")),
                }
            }
        }
        other => Err(anyhow::anyhow!("unknown agent RPC method: {other}")),
    };

    match result {
        Ok(data) => (StatusCode::OK, Json(json!({ "ok": true, "data": data }))),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": err.to_string() })),
        ),
    }
}

// The service is bound exclusively behind the client-certificate verifier.
// A terminal additionally requires explicit local opt-in and the enrollment token.
async fn terminal(
    State(state): State<AgentState>,
    axum::extract::Query(q): axum::extract::Query<crate::pty::RemoteQuery>,
    headers: HeaderMap,
    ws: axum::extract::ws::WebSocketUpgrade,
) -> Result<axum::response::Response, StatusCode> {
    let token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or_default();
    if !state.allow_terminal
        || token.is_empty()
        || sha256_hex(token) != state.token_hash
        || headers.contains_key("origin")
    {
        return Err(StatusCode::FORBIDDEN);
    }
    q.validate().map_err(|_| StatusCode::BAD_REQUEST)?;
    let target = if q.kind == "container" {
        let shell = crate::pty::allowed_shell(&q.shell).ok_or(StatusCode::BAD_REQUEST)?;
        crate::pty::Target::Container(q.container, shell)
    } else {
        crate::pty::Target::Host(state.layout.root.clone())
    };
    Ok(ws
        .max_message_size(1024 * 1024)
        .on_upgrade(move |socket| crate::pty::serve(socket, target, q.cols, q.rows, || true)))
}

fn agent_router(state: AgentState) -> Router {
    Router::new()
        .route("/agent/v1/rpc", post(handle_rpc))
        .route("/agent/v1/terminal", axum::routing::get(terminal))
        .layer(DefaultBodyLimit::max(4 * 1024 * 1024))
        .with_state(state)
}

#[cfg(test)]
pub async fn serve_on_listener(
    listener: TcpListener,
    acceptor: TlsAcceptor,
    token_hash: String,
) -> Result<()> {
    serve(
        listener,
        acceptor,
        token_hash,
        Layout::new("/opt/armilore"),
        false,
    )
    .await
}

async fn serve(
    listener: TcpListener,
    acceptor: TlsAcceptor,
    token_hash: String,
    layout: Layout,
    allow_terminal: bool,
) -> Result<()> {
    let listen_port = listener.local_addr()?.port();
    let app = agent_router(AgentState {
        token_hash,
        layout: Arc::new(layout),
        listen_port,
        allow_terminal: allow_terminal && cfg!(target_os = "linux"),
    });
    loop {
        let (stream, _) = listener.accept().await?;
        let acceptor = acceptor.clone();
        let router = app.clone();
        tokio::spawn(async move {
            let Ok(Ok(tls_stream)) =
                tokio::time::timeout(std::time::Duration::from_secs(10), acceptor.accept(stream))
                    .await
            else {
                return;
            };
            let io = TokioIo::new(tls_stream);
            let svc = TowerToHyperService::new(router);
            let _ = HyperBuilder::new(TokioExecutor::new())
                .serve_connection_with_upgrades(io, svc)
                .await;
        });
    }
}

pub async fn run_agent_cli(
    listen: &str,
    ca_path: &Path,
    cert_path: &Path,
    key_path: &Path,
    token: &str,
    root: &Path,
    allow_terminal: bool,
) -> Result<()> {
    ensure!(
        root.is_absolute()
            && root.parent().is_some()
            && !root.is_symlink()
            && !root
                .components()
                .any(|p| matches!(p, std::path::Component::ParentDir)),
        "invalid agent data root"
    );
    let layout = Layout::new(root);
    ensure!(!token.trim().is_empty(), "--token is required");
    let addr: SocketAddr = listen.parse().context("invalid --listen address")?;
    let ca_pem = std::fs::read_to_string(ca_path).context("read --ca")?;
    let cert_pem = std::fs::read_to_string(cert_path).context("read --cert")?;
    let key_pem = std::fs::read_to_string(key_path).context("read --key")?;
    let acceptor = build_mtls_acceptor(&ca_pem, &cert_pem, &key_pem)?;
    // Check the supplied credentials before creating any agent directories.
    if !layout.sites_dir.try_exists()? {
        std::fs::create_dir_all(&layout.sites_dir)?;
    }
    ensure!(
        layout.sites_dir.symlink_metadata()?.is_dir(),
        "invalid sites root"
    );
    let listener = TcpListener::bind(addr).await?;
    tracing::info!(
        "Armilore Agent v{} listening with mTLS on https://{addr}/agent/v1/rpc",
        env!("CARGO_PKG_VERSION")
    );
    serve(
        listener,
        acceptor,
        sha256_hex(token.trim()),
        layout,
        allow_terminal,
    )
    .await
}
