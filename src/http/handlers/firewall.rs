//! The HTTP boundary for host firewall operations. Administrative changes finish
//! independently of the client connection so rollback and auditing can complete.
use crate::firewall::{
    self, CreateFirewallRuleRequest, CreateForwardRequest, CreateIpRuleRequest,
    Fail2banActionRequest, Operator, ToggleFirewallRequest,
};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{delete, get, post};

    axum::Router::new()
        .route("/firewall", get(firewall_status))
        .route("/firewall/docker", get(exposures).post(expose))
        .route("/firewall/reload", post(reload))
        .route("/firewall/toggle", post(toggle_firewall))
        .route("/firewall/pending", get(pending).post(decide))
        .route("/firewall/rules", post(create_rule))
        .route("/firewall/rules/{id}", delete(delete_rule))
        .route("/firewall/rules/{id}/record", delete(forget_rule))
        .route("/firewall/rules/{id}/restore", post(restore_rule))
        .route(
            "/firewall/forwards",
            get(list_forwards).post(create_forward),
        )
        .route("/firewall/forwards/{id}", delete(delete_forward))
        .route(
            "/firewall/ip-rules",
            get(list_ip_rules).post(create_ip_rule),
        )
        .route("/firewall/ip-rules/{id}", delete(delete_ip_rule))
        .route("/firewall/ping", get(ping_status).post(toggle_ping))
        .route(
            "/security/fail2ban",
            get(fail2ban_status).post(fail2ban_operate),
        )
}

async fn change<T: Send + 'static>(
    work: impl Future<Output = anyhow::Result<T>> + Send + 'static,
) -> Result<T, ApiError> {
    super::finish_change(
        async move { work.await.map_err(|e| ApiError::bad_request(e.to_string())) },
    )
    .await
}

#[derive(Deserialize)]
pub struct Decision {
    id: String,
    keep: bool,
}

#[derive(Deserialize)]
pub struct TogglePingRequest {
    enabled: bool,
}

pub async fn firewall_status(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    ok_value(firewall::collect_firewall_status(&state).await?)
}
async fn exposures(_: AdminUser) -> ApiResult {
    ok_value(firewall::exposure::list().await?)
}
async fn expose(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<firewall::exposure::Exposure>,
) -> ApiResult {
    change(Operator::new(state, user.username, client_ip(&headers)).expose(req)).await?;
    ok_value(json!(true))
}
async fn reload(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    change(Operator::new(state, user.username, client_ip(&headers)).reload()).await?;
    ok_value(json!(true))
}

pub async fn toggle_firewall(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<ToggleFirewallRequest>,
) -> ApiResult {
    let op = Operator::new(state, user.username, client_ip(&headers));
    let pending = change(op.toggle(req)).await?;
    ok_value(json!({"pending": pending}))
}

pub async fn pending(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    ok_value(json!({"pending": firewall::safety::pending(&state)?}))
}

pub async fn decide(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Decision>,
) -> ApiResult {
    let op = Operator::new(state, user.username, client_ip(&headers));
    change(op.decide(req.id, req.keep)).await?;
    ok_value(json!({"kept": req.keep}))
}

pub async fn create_rule(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateFirewallRuleRequest>,
) -> ApiResult {
    let op = Operator::new(state, user.username, client_ip(&headers));
    ok_json(change(op.create_rule(req)).await?)
}

pub async fn restore_rule(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let op = Operator::new(state, user.username, client_ip(&headers));
    change(op.restore_rule(id)).await?;
    ok_value(json!({"restored":id}))
}

pub async fn forget_rule(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let op = Operator::new(state, user.username, client_ip(&headers));
    change(op.forget_rule(id)).await?;
    ok_value(json!({"removed_record":id}))
}

pub async fn delete_rule(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let op = Operator::new(state, user.username, client_ip(&headers));
    if !change(op.delete_rule(id)).await? {
        return Err(ApiError::not_found("firewall rule not found"));
    }
    ok_value(json!({"deleted":id}))
}

pub async fn list_ip_rules(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    ok_json(firewall::list_ip_rules(&state)?)
}

pub async fn create_ip_rule(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateIpRuleRequest>,
) -> ApiResult {
    let op = Operator::new(state, user.username, client_ip(&headers));
    let id = change(op.create_ip_rule(req)).await?;
    ok_value(json!({"id":id}))
}

pub async fn delete_ip_rule(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let op = Operator::new(state, user.username, client_ip(&headers));
    change(op.delete_ip_rule(id)).await?;
    ok_value(json!({"deleted":id}))
}

pub async fn list_forwards(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    ok_json(firewall::list_forwards(&state)?)
}

pub async fn create_forward(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateForwardRequest>,
) -> ApiResult {
    let op = Operator::new(state, user.username, client_ip(&headers));
    let id = change(op.create_forward(req)).await?;
    ok_value(json!({"id":id}))
}

pub async fn delete_forward(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let op = Operator::new(state, user.username, client_ip(&headers));
    change(op.delete_forward(id)).await?;
    ok_value(json!({"deleted":id}))
}

pub async fn ping_status(_: AdminUser) -> ApiResult {
    let current = firewall::ping_status();
    ok_value(json!({
        "available":current.is_some(),
        "editable":current.is_some(),
        "ping_enabled":current
    }))
}

pub async fn toggle_ping(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<TogglePingRequest>,
) -> ApiResult {
    let op = Operator::new(state, user.username, client_ip(&headers));
    change(op.toggle_ping(req.enabled)).await?;
    ok_value(json!({"ping_enabled":req.enabled}))
}

#[derive(Deserialize)]
pub struct Fail2banQuery {
    jail: Option<String>,
}

pub async fn fail2ban_status(_: AdminUser, Query(query): Query<Fail2banQuery>) -> ApiResult {
    ok_value(firewall::fail2ban_status(query.jail.as_deref()).await?)
}

pub async fn fail2ban_operate(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Fail2banActionRequest>,
) -> ApiResult {
    let op = Operator::new(state, user.username, client_ip(&headers));
    change(op.fail2ban_operate(req)).await?;
    ok_value(json!({"ok":true}))
}
