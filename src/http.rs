//! HTTP layer. Every route lives under the security entrance: the JSON API at
//! `/{entrance}/api/v1` and the embedded SPA at `/{entrance}/`. Anything else is a plain
//! 404.

mod error;
mod extract;
mod handlers;
pub(crate) use handlers::apps::check_instance_removal;
mod middleware;
mod spa;
pub(crate) use handlers::firewall::agent as agent_firewall;
pub(crate) use handlers::firewall::safety::resume_firewall_switch;

use crate::state::AppState;
use axum::Router;
use axum::body::Body;
use axum::extract::DefaultBodyLimit;
use axum::http::{Response, StatusCode, header};
use axum::middleware::{from_fn, from_fn_with_state};
use axum::routing::{delete, get, post, put};
use handlers::{
    acme, apps, auth, backup_cloud, backups, certificates, containers, containers_exec, databases,
    databases_ops, files, files_advanced, firewall, host_toolbox, logs, mcp, members, monitor,
    nodes, nodes_agent, panel, schedules, system_ops, tasks, terminal, tokens, websites,
};
use tower_http::compression::CompressionLayer;

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(panel::health))
        .route(
            "/panel/branding",
            get(panel::branding).put(panel::update_branding),
        )
        .route("/version", get(panel::version_info))
        .route("/version/check", get(panel::check_version))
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
        .route("/dashboard/quick-apps", put(monitor::save_quick_apps))
        .route("/system/info", get(monitor::system_info))
        .route("/system/distro", get(system_ops::distro_info))
        .route("/system/processes/kill", post(monitor::kill_process))
        .route(
            "/toolbox/ssh",
            get(host_toolbox::get_ssh_toolbox).put(host_toolbox::save_ssh_config),
        )
        .route("/toolbox/ssh/keys", post(host_toolbox::add_ssh_key))
        .route(
            "/toolbox/ssh/keys/{index}",
            delete(host_toolbox::delete_ssh_key),
        )
        .route(
            "/toolbox/host",
            get(host_toolbox::get_host_toolbox).put(host_toolbox::save_host_toolbox),
        )
        .route("/toolbox/time/sync", post(host_toolbox::sync_host_time))
        .route(
            "/toolbox/daemons/{name}/limits",
            put(host_toolbox::save_daemon_limits),
        )
        .route("/toolbox/swap", post(host_toolbox::configure_swap))
        .route(
            "/toolbox/fstab",
            get(host_toolbox::list_fstab)
                .post(host_toolbox::save_fstab)
                .delete(host_toolbox::delete_fstab),
        )
        .route(
            "/toolbox/daemons",
            get(host_toolbox::list_daemons).post(host_toolbox::create_daemon),
        )
        .route(
            "/toolbox/daemons/{name}/{action}",
            post(host_toolbox::control_daemon),
        )
        .route(
            "/system/registered-services",
            get(system_ops::registered_services),
        )
        .route("/apps/adopt/{id}/detach", post(system_ops::detach_service))
        .route("/apps", get(apps::list_apps))
        .route("/apps/installed", get(apps::list_installed))
        .route("/apps/installed/order", put(apps::save_installed_order))
        .route(
            "/apps/installed/{install_id}/home",
            put(apps::set_installed_home),
        )
        .route(
            "/apps/installed/{install_id}/config",
            get(apps::get_installed_config).put(apps::update_installed_config),
        )
        .route(
            "/apps/installed/{install_id}/delete-check",
            get(apps::delete_check),
        )
        .route(
            "/apps/installed/{install_id}/operate",
            post(apps::operate_installed),
        )
        .route(
            "/apps/settings",
            get(apps::get_store_settings).put(apps::update_store_settings),
        )
        .route("/apps/sync", post(apps::sync_app_store))
        .route("/apps/host-limits", get(apps::host_limits))
        .route("/apps/preference", put(apps::save_preference))
        .route("/apps/order", put(apps::save_order))
        .route("/apps/{id}/logo", get(apps::app_logo))
        .route("/apps/{id}/detail", get(apps::app_detail))
        .route(
            "/apps/{id}/config",
            get(apps::get_app_config).put(apps::update_app_config),
        )
        .route("/apps/{id}/install", post(apps::install_app))
        .route("/apps/{id}/operate", post(apps::operate_app))
        .route(
            "/apps/installed/{install_id}/logs",
            get(apps::instance_logs),
        )
        .route("/apps/{id}/native/usage", get(apps::get_native_usage))
        .route("/apps/{id}/native/profile", get(apps::get_native_profile))
        .route("/apps/{id}/native/config", put(apps::save_native_config))
        .route("/apps/{id}/native/tune", put(apps::save_native_tune))
        .route("/apps/{id}/native/clear-log", post(apps::clear_native_log))
        .route("/databases/{id}/inventory", get(databases::inventory))
        .route("/tasks", get(tasks::list_tasks))
        .route("/tasks/{id}", get(tasks::get_task))
        .route("/tasks/{id}/cancel", post(tasks::cancel_task))
        .route("/tasks/{id}/retry", post(tasks::retry_task))
        .route("/tasks/run", post(tasks::run_task))
        .route(
            "/websites",
            get(websites::list_websites).post(websites::save_website),
        )
        .route("/websites/presets", get(websites::rewrite_presets))
        .route("/websites/engines", get(websites::engines))
        .route("/websites/php-runtimes", get(websites::php_runtimes))
        .route("/websites/{id}/toggle", post(websites::toggle_website))
        .route("/websites/{id}/apply", post(websites::apply_website))
        .route("/websites/{id}/logs/{kind}", get(websites::website_logs))
        .route("/websites/{id}/preview", get(websites::preview_website))
        .route(
            "/websites/{id}/raw-config",
            get(websites::get_raw_config).put(websites::save_raw_config),
        )
        .route("/websites/{id}/rollback", post(websites::rollback_config))
        .route("/websites/{id}", delete(websites::delete_website))
        .route(
            "/acme/accounts",
            get(acme::list_accounts).post(acme::create_account),
        )
        .route("/acme/accounts/{id}", delete(acme::delete_account))
        .route(
            "/acme/dns-providers",
            get(acme::list_dns_providers).post(acme::create_dns_provider),
        )
        .route(
            "/acme/dns-providers/{id}",
            delete(acme::delete_dns_provider),
        )
        .route(
            "/acme/orders",
            get(acme::list_orders).post(acme::create_order),
        )
        .route("/acme/orders/{id}/renew", post(acme::renew_order))
        .route("/acme/orders/{id}", delete(acme::delete_order))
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
        .route("/files/download", get(files::download_file))
        .route("/files/batch", post(files_advanced::batch_files))
        .route("/files/search", get(files_advanced::search_files))
        .route("/files/size", get(files_advanced::dir_size))
        .route("/files/fetch-url", post(files_advanced::fetch_url))
        .route("/files/ownership", post(files_advanced::set_ownership))
        .route(
            "/files/favorites",
            get(files_advanced::list_favorites).post(files_advanced::add_favorite),
        )
        .route(
            "/files/favorites/{id}",
            delete(files_advanced::delete_favorite),
        )
        .route(
            "/files/upload",
            post(files::upload_file).layer(DefaultBodyLimit::max(crate::files::MAX_UPLOAD_BYTES)),
        )
        .route(
            "/files/edit",
            post(files::edit_file_entry).layer(DefaultBodyLimit::max(12 * 1024 * 1024)),
        )
        .route("/ws/terminal", get(terminal::terminal_ws))
        .route(
            "/ws/nodes/{id}/terminal",
            get(handlers::nodes_terminal::open),
        )
        .route(
            "/ws/containers/{target}/exec",
            get(containers_exec::container_exec_ws),
        )
        .route("/containers", get(containers::list_containers))
        .route(
            "/containers/registries",
            get(containers::registries).post(containers::registry_auth),
        )
        .route("/containers/overview", get(containers::overview))
        .route("/containers/disk-usage", get(containers::disk_usage))
        .route("/containers/templates", get(containers::templates))
        .route(
            "/containers/daemon",
            get(containers::get_daemon_config).put(containers::save_daemon_config),
        )
        .route("/containers/detail", get(containers::detail))
        .route("/containers/action", post(containers::operate))
        .route(
            "/schedules",
            get(schedules::list_schedules).post(schedules::create_schedule),
        )
        .route("/schedules/{id}", delete(schedules::delete_schedule))
        .route("/schedules/{id}/run", post(schedules::run_schedule))
        .route("/backups/{name}/verify", post(backups::verify_backup))
        .route("/backups/{name}/download", get(backups::download_backup))
        .route("/backups/{name}", delete(backups::delete_backup))
        .route("/firewall", get(firewall::firewall_status))
        .route("/firewall/toggle", post(firewall::toggle_firewall))
        .route(
            "/firewall/pending",
            get(firewall::safety::pending).post(firewall::safety::decide),
        )
        .route("/firewall/rules", post(firewall::create_rule))
        .route("/firewall/rules/{id}", delete(firewall::delete_rule))
        .route("/firewall/rules/{id}/record", delete(firewall::forget_rule))
        .route("/firewall/rules/{id}/restore", post(firewall::restore_rule))
        .route(
            "/firewall/forwards",
            get(firewall::advanced::list_forwards).post(firewall::advanced::create_forward),
        )
        .route(
            "/firewall/forwards/{id}",
            delete(firewall::advanced::delete_forward),
        )
        .route(
            "/firewall/ip-rules",
            get(firewall::advanced::list_ip_rules).post(firewall::advanced::create_ip_rule),
        )
        .route(
            "/firewall/ip-rules/{id}",
            delete(firewall::advanced::delete_ip_rule),
        )
        .route(
            "/firewall/ping",
            get(firewall::advanced::ping_status).post(firewall::advanced::toggle_ping),
        )
        .route(
            "/security/fail2ban",
            get(firewall::advanced::fail2ban_status).post(firewall::advanced::fail2ban_operate),
        )
        .route("/nodes", get(nodes::list_nodes).post(nodes::create_node))
        .route("/nodes/probe-all", post(nodes::probe_all_nodes))
        .route("/nodes/{id}/probe", post(nodes::probe_node))
        .route("/nodes/{id}/enroll", post(nodes_agent::enroll_node))
        .route("/nodes/{id}/agent", get(nodes_agent::agent_status))
        .route(
            "/nodes/{id}/rpc",
            post(nodes_agent::node_rpc).layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route(
            "/nodes/{id}",
            put(nodes::update_node).delete(nodes::delete_node),
        )
        .route(
            "/backups",
            get(backups::list_backups).post(backups::create_backup),
        )
        .route(
            "/backup-targets",
            get(backup_cloud::list_targets).post(backup_cloud::save_target),
        )
        .route("/backup-targets/{id}", delete(backup_cloud::delete_target))
        .route("/backup-targets/{id}/test", post(backup_cloud::test_target))
        .route(
            "/backup-records",
            get(backup_cloud::list_records).post(backup_cloud::create_record),
        )
        .route(
            "/backup-records/{id}/retrieve",
            post(backup_cloud::retrieve_record),
        )
        .route(
            "/backup-records/{id}/restore",
            post(backup_cloud::restore_record),
        )
        .route(
            "/backup-records/{id}/download",
            get(backup_cloud::download_record),
        )
        .route("/backup-records/{id}", delete(backup_cloud::delete_record))
        .route(
            "/logs/operations",
            get(logs::list_operation_logs).delete(logs::clear_operation_logs),
        )
        .route(
            "/logs/access",
            get(logs::list_access_logs).delete(logs::clear_access_logs),
        )
        .route(
            "/logs/system",
            get(logs::get_system_logs).delete(logs::clear_system_log),
        )
        .route(
            "/logs/tasks",
            get(logs::list_task_logs).delete(logs::clear_task_logs),
        )
        .route("/logs/host", get(logs::list_host_logs))
        .route("/logs/ssh", get(logs::list_ssh_logs))
        .route("/logs/ssh/export", get(logs::export_ssh_logs))
        .route(
            "/logs/websites",
            get(logs::get_website_logs).delete(logs::clear_website_log),
        )
        .route(
            "/database-profiles",
            get(databases::list_db_profiles).post(databases::save_db_profile),
        )
        .route("/database-profiles/test", post(databases::test_db_profile))
        .route(
            "/database-profiles/{name}",
            delete(databases::delete_db_profile),
        )
        .route(
            "/databases/ops/inventory",
            post(databases_ops::remote_inventory),
        )
        .route(
            "/databases/ops/create-db",
            post(databases_ops::create_database),
        )
        .route(
            "/databases/ops/create-user",
            post(databases_ops::create_user),
        )
        .route(
            "/databases/ops/slow-queries",
            post(databases_ops::slow_queries),
        )
        .route(
            "/members",
            get(members::list_members).post(members::create_member),
        )
        .route(
            "/members/{id}",
            put(members::update_member).delete(members::delete_member),
        )
        .route(
            "/tokens",
            get(tokens::list_api_tokens).post(tokens::create_api_token),
        )
        .route("/tokens/{id}", delete(tokens::delete_api_token))
        .route("/mcp", get(mcp::mcp_status))
        .route("/mcp/toggle", post(mcp::mcp_toggle))
        .route("/mcp/keys", post(mcp::create_mcp_key))
        .route(
            "/mcp/keys/{id}",
            put(mcp::toggle_mcp_key).delete(mcp::delete_mcp_key),
        )
        .route("/mcp/rpc", post(mcp::mcp_rpc));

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
