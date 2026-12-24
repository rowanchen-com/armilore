use crate::embed::serve_spa;
use crate::handlers::{apps, auth, monitor, ops, websites,files};
use crate::state::AppState;
use axum::Router;
use axum::body::Body;
use axum::extract::{Path, Request, State};
use axum::http::{Response, StatusCode};
use axum::middleware::{self, Next};
use axum::routing::{delete, get, post, put};
use tower_http::compression::CompressionLayer;

pub fn build_router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(auth::health))
        .route("/version", get(auth::version_info))
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route("/auth/session", get(auth::session_info))
        .route("/auth/password", post(auth::change_password))
        .route("/auth/mfa", get(auth::mfa_status).post(auth::mfa_action))
        .route("/panel/access", get(auth::get_panel_access).put(auth::update_panel_access))
        .route("/panel/cert", post(auth::manage_panel_cert))
        .route("/overview", get(monitor::overview))
        .route("/monitor/thresholds", get(monitor::get_thresholds).put(monitor::update_thresholds))
        .route("/monitor/alerts", get(monitor::list_alerts))
        .route("/dashboard/memo", put(monitor::save_memo))
        .route("/system/info", get(monitor::system_info))
        .route("/system/processes/kill", post(monitor::kill_process))
        .route("/apps", get(apps::list_apps))
        .route("/apps/{id}/logo", get(apps::app_logo))
        .route("/apps/preference", put(apps::save_preference))
        .route("/apps/order", put(apps::save_order))
        .route("/tasks", get(apps::list_tasks))
        .route("/tasks/{id}", get(apps::get_task))
        .route("/tasks/run", post(apps::run_task))
        .route("/websites", get(websites::list_websites).post(websites::save_website))
        .route("/websites/{id}/toggle", post(websites::toggle_website))
        .route("/websites/{id}/apply", post(websites::apply_website))
        .route("/websites/{id}/preview", get(websites::preview_website))
        .route("/websites/{id}", delete(websites::delete_website))
        .route("/certificates", get(websites::list_certificates).post(websites::create_certificate))
        .route("/certificates/{id}", delete(websites::delete_certificate))
        .route("/files", get(files::list_files))
        .route("/files/recovery",get(files::recovery))
        .route("/files/read", get(files::read_file_content))
        .route("/files/edit", post(files::edit_file_entry).layer(axum::extract::DefaultBodyLimit::max(12*1024*1024)))
        .route("/ws/terminal", get(ops::terminal_ws))
        .route("/containers", get(ops::list_containers))
        .route("/schedules", get(ops::list_schedules).post(ops::create_schedule))
        .route("/schedules/{id}", delete(ops::delete_schedule))
        .route("/schedules/{id}/run",post(ops::run_schedule))
        .route("/backups/{name}/verify",post(ops::verify_backup))
        .route("/firewall", get(ops::firewall_status))
        .route("/nodes", get(ops::list_nodes).post(ops::create_node))
        .route("/nodes/{id}", delete(ops::delete_node))
        .route("/backups", get(ops::list_backups).post(ops::create_backup))
        .route("/logs/operations", get(ops::list_operation_logs))
        .route("/database-profiles", get(ops::list_db_profiles).post(ops::save_db_profile))
        .route("/database-profiles/{name}", delete(ops::delete_db_profile))
        .route("/members", get(ops::list_members).post(ops::create_member))
        .route("/members/{id}", delete(ops::delete_member))
        .route("/tokens", get(ops::list_api_tokens).post(ops::create_api_token))
        .route("/tokens/{id}", delete(ops::delete_api_token))
        .route("/mcp", get(ops::mcp_status))
        .route("/mcp/toggle", post(ops::mcp_toggle))
        .route("/mcp/keys", post(ops::create_mcp_key))
        .route("/mcp/keys/{id}", delete(ops::delete_mcp_key));

    Router::new()
        .nest("/{entrance}/api/v1", api)
        .route("/{entrance}/api/{*rest}", get(api_not_found).post(api_not_found).put(api_not_found).delete(api_not_found))
        .route("/{entrance}", get(spa_root)) // guard redirects to trailing slash
        .route("/{entrance}/", get(spa_root))
        .route("/{entrance}/{*path}", get(spa_catchall))
        .layer(middleware::from_fn_with_state(state.clone(), entrance_guard))
        .layer(CompressionLayer::new())
        .fallback(not_found_404)
        .with_state(state)
}

async fn entrance_guard(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Response<Body> {
    let peer=req.extensions().get::<axum::extract::ConnectInfo<std::net::SocketAddr>>().map(|p|p.0.ip().to_string()).unwrap_or_default();
    req.headers_mut().remove("x-forwarded-for");
    req.headers_mut().remove("x-real-ip");
    if let Ok(ip)=peer.parse(){req.headers_mut().insert("x-real-ip",ip);}
    if let Some(origin)=req.headers().get("origin"){
        let host=req.headers().get("host").and_then(|h|h.to_str().ok()).or_else(||req.uri().authority().map(|a|a.as_str())).unwrap_or("");
        let scheme=if state.tls_active{"https"}else{"http"};
        let local_dev = state.dev_mode && matches!(origin.to_str().unwrap_or(""),"http://127.0.0.1:5173"|"http://localhost:5173");
        if !local_dev && (host.is_empty()||!origin.as_bytes().eq_ignore_ascii_case(format!("{scheme}://{host}").as_bytes())){
            return Response::builder().status(StatusCode::FORBIDDEN).body(Body::empty()).unwrap();
        }
    }
    let expected = state.entrance();
    let path = req.uri().path();

    // Check optional bind-domain enforcement
    if let Ok(cfg) = state.config.read() {
        if cfg.bind_domain_enabled && !cfg.bind_domain.is_empty() && !state.dev_mode {
            let host = req
                .headers()
                .get(axum::http::header::HOST)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .split(':')
                .next()
                .unwrap_or("");
            if !host.eq_ignore_ascii_case(&cfg.bind_domain) {
                return Response::builder()
                    .status(StatusCode::FORBIDDEN)
                    .body(Body::from("Domain access restricted"))
                    .unwrap();
            }
        }
    }

    let seg = path.trim_start_matches('/').split('/').next().unwrap_or("");
    if seg != expected {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Body::from("404 Not Found"))
            .unwrap();
    }

    // Redirect bare `/{entrance}` -> `/{entrance}/` so relative `<base href>` works cleanly
    if path == format!("/{expected}") {
        return Response::builder()
            .status(StatusCode::MOVED_PERMANENTLY)
            .header(axum::http::header::LOCATION, format!("/{expected}/"))
            .body(Body::empty())
            .unwrap();
    }

    let mut response=next.run(req).await;
 response.headers_mut().insert("x-content-type-options",axum::http::HeaderValue::from_static("nosniff"));
 response.headers_mut().insert("referrer-policy",axum::http::HeaderValue::from_static("no-referrer"));
 response.headers_mut().insert("x-frame-options",axum::http::HeaderValue::from_static("DENY"));
 response
}

async fn spa_root(State(state): State<AppState>) -> Response<Body> {
    serve_spa(&state.entrance(), "")
}

async fn spa_catchall(
    State(state): State<AppState>,
    Path((_entrance, path)): Path<(String, String)>,
) -> Response<Body> {
    serve_spa(&state.entrance(), &path)
}

async fn api_not_found() -> Response<Body> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(axum::http::header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"ok":false,"error":"api route not found"}"#))
        .unwrap()
}

async fn not_found_404() -> Response<Body> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .body(Body::from("404 Not Found"))
        .unwrap()
}
