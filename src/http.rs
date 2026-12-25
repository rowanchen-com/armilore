//! HTTP layer. Every route lives under the security entrance: the JSON API at
//! `/{entrance}/api/v1` and the embedded SPA at `/{entrance}/`. Anything else is a plain
//! 404.

mod error;
mod extract;
mod handlers;
mod middleware;
mod spa;

use crate::state::AppState;
use axum::Router;
use axum::body::Body;
use axum::extract::DefaultBodyLimit;
use axum::http::{Response, StatusCode, header};
use axum::middleware::{from_fn, from_fn_with_state};
use axum::routing::{delete, get, post, put};
use handlers::{
    apps, auth, backups, certificates, containers, databases, files, firewall, logs, mcp, members,
    monitor, nodes, panel, schedules, tasks, terminal, tokens, websites,
};
use tower_http::compression::CompressionLayer;

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(panel::health))
        .route("/version", get(panel::version_info))
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route("/auth/session", get(auth::session_info))
        .route("/auth/password", post(auth::change_password))
        .route("/auth/mfa", get(auth::mfa_status).post(auth::mfa_action))
        .route(
            "/panel/access",
            get(panel::get_panel_access).put(panel::update_panel_access),
        )
        .route("/panel/cert", post(panel::manage_panel_cert))
        .route("/overview", get(monitor::overview))
        .route(
            "/monitor/thresholds",
            get(monitor::get_thresholds).put(monitor::update_thresholds),
        )
        .route("/monitor/alerts", get(monitor::list_alerts))
        .route("/dashboard/memo", put(monitor::save_memo))
        .route("/system/info", get(monitor::system_info))
        .route("/system/processes/kill", post(monitor::kill_process))
        .route("/apps", get(apps::list_apps))
        .route("/apps/{id}/logo", get(apps::app_logo))
        .route("/apps/preference", put(apps::save_preference))
        .route("/apps/order", put(apps::save_order))
        .route("/tasks", get(tasks::list_tasks))
        .route("/tasks/{id}", get(tasks::get_task))
        .route("/tasks/run", post(tasks::run_task))
        .route(
            "/websites",
            get(websites::list_websites).post(websites::save_website),
        )
        .route("/websites/{id}/toggle", post(websites::toggle_website))
        .route("/websites/{id}/apply", post(websites::apply_website))
        .route("/websites/{id}/preview", get(websites::preview_website))
        .route("/websites/{id}", delete(websites::delete_website))
        .route(
            "/certificates",
            get(certificates::list_certificates).post(certificates::create_certificate),
        )
        .route(
            "/certificates/{id}",
            delete(certificates::delete_certificate),
        )
        .route("/files", get(files::list_files))
        .route("/files/recovery", get(files::recovery))
        .route("/files/read", get(files::read_file_content))
        .route(
            "/files/edit",
            post(files::edit_file_entry).layer(DefaultBodyLimit::max(12 * 1024 * 1024)),
        )
        .route("/ws/terminal", get(terminal::terminal_ws))
        .route("/containers", get(containers::list_containers))
        .route(
            "/schedules",
            get(schedules::list_schedules).post(schedules::create_schedule),
        )
        .route("/schedules/{id}", delete(schedules::delete_schedule))
        .route("/schedules/{id}/run", post(schedules::run_schedule))
        .route("/backups/{name}/verify", post(backups::verify_backup))
        .route("/firewall", get(firewall::firewall_status))
        .route("/nodes", get(nodes::list_nodes).post(nodes::create_node))
        .route("/nodes/{id}", delete(nodes::delete_node))
        .route(
            "/backups",
            get(backups::list_backups).post(backups::create_backup),
        )
        .route("/logs/operations", get(logs::list_operation_logs))
        .route(
            "/database-profiles",
            get(databases::list_db_profiles).post(databases::save_db_profile),
        )
        .route(
            "/database-profiles/{name}",
            delete(databases::delete_db_profile),
        )
        .route(
            "/members",
            get(members::list_members).post(members::create_member),
        )
        .route("/members/{id}", delete(members::delete_member))
        .route(
            "/tokens",
            get(tokens::list_api_tokens).post(tokens::create_api_token),
        )
        .route("/tokens/{id}", delete(tokens::delete_api_token))
        .route("/mcp", get(mcp::mcp_status))
        .route("/mcp/toggle", post(mcp::mcp_toggle))
        .route("/mcp/keys", post(mcp::create_mcp_key))
        .route("/mcp/keys/{id}", delete(mcp::delete_mcp_key));

    // The last layer added runs first. Requests pass compression, client-IP pinning, the
    // Origin, bind-domain and entrance checks, then the route; only routed responses get
    // the security headers. The fallback is added after the layers, so it bypasses them.
    Router::new()
        .nest("/{entrance}/api/v1", api)
        .route(
            "/{entrance}/api/{*rest}",
            get(api_not_found)
                .post(api_not_found)
                .put(api_not_found)
                .delete(api_not_found),
        )
        .route("/{entrance}", get(spa::root)) // the entrance guard redirects to the trailing slash
        .route("/{entrance}/", get(spa::root))
        .route("/{entrance}/{*path}", get(spa::catchall))
        .layer(from_fn(middleware::security_headers))
        .layer(from_fn_with_state(
            state.clone(),
            middleware::entrance_guard,
        ))
        .layer(from_fn_with_state(
            state.clone(),
            middleware::bind_domain_check,
        ))
        .layer(from_fn_with_state(state.clone(), middleware::origin_check))
        .layer(from_fn(middleware::pin_client_ip))
        .layer(CompressionLayer::new())
        .fallback(not_found_404)
        .with_state(state)
}

async fn api_not_found() -> Response<Body> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"ok":false,"error":"api route not found"}"#))
        .unwrap()
}

async fn not_found_404() -> Response<Body> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .body(Body::from("404 Not Found"))
        .unwrap()
}
