//! Session-bound WebSocket proxy. The master selects the current enrollment
//! and adds agent credentials only on the mutually authenticated connection.
use crate::http::{
    error::ApiError,
    extract::{AdminUser, client_ip},
};
use crate::{
    auth::{authenticate_request, sha256_hex},
    pty::RemoteQuery,
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use axum::{
    extract::{
        Path, Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, Uri},
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use tokio::{
    net::TcpStream,
    time::{Duration, timeout},
};
use tokio_rustls::{TlsConnector, client::TlsStream};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{Message as Wire, client::IntoClientRequest, protocol::WebSocketConfig},
};

type RemoteSocket = WebSocketStream<TlsStream<TcpStream>>;
const LIMIT: usize = 1024 * 1024;

fn still_authorized(
    state: &AppState,
    headers: &HeaderMap,
    admin: i64,
    node: i64,
    binding: &str,
) -> bool {
    if !authenticate_request(&state.db, headers).is_some_and(|u| u.id == admin && u.is_admin()) {
        return false;
    }
    state.db.with_conn(|c|{
        let pem:String=c.query_row("SELECT server_cert_pem FROM node_agent_tokens WHERE node_id=?1 AND token_plain<>''",
            [node],|r|r.get(0))?;
        Ok(sha256_hex(pem)==binding)
    }).unwrap_or(false)
}

async fn connect(state: &AppState, id: i64, q: &RemoteQuery) -> Result<RemoteSocket> {
    let (endpoint,ca,cert,key,token,server):(String,String,String,String,String,String)=state.db.with_conn(|c|{
        Ok(c.query_row("SELECT n.endpoint,a.ca_pem,a.client_cert_pem,a.client_key_pem,a.token_plain,a.server_cert_pem
            FROM host_nodes n JOIN node_agent_tokens a ON a.node_id=n.id WHERE n.id=?1",[id],
            |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)))?)
    })?;
    ensure!(
        !server.is_empty() && sha256_hex(server) == q.binding && !token.is_empty(),
        "node binding changed"
    );
    let key = crate::agent::unseal(state, id, "key", &key)?;
    let token = crate::agent::unseal(state, id, "token", &token)?;
    let config = crate::net_http::mtls_config(&ca, &cert, &key)?;
    let uri: Uri = endpoint.parse()?;
    ensure!(
        uri.scheme_str() == Some("https") && uri.query().is_none(),
        "invalid agent endpoint"
    );
    let authority = uri.authority().context("missing agent authority")?;
    ensure!(!authority.as_str().contains('@'), "invalid agent authority");
    let host = authority.host().trim_matches(['[', ']']);
    let port = authority.port_u16().unwrap_or(443);
    let prefix = uri
        .path()
        .trim_end_matches('/')
        .trim_end_matches("/agent/v1/rpc");
    let shell = crate::pty::allowed_shell(&q.shell).context("unsupported container shell")?;
    let url = format!(
        "wss://{authority}{prefix}/agent/v1/terminal?kind={}&container={}&shell={shell}&cols={}&rows={}",
        q.kind, q.container, q.cols, q.rows
    );
    let mut request = url.into_client_request()?;
    let mut auth = axum::http::HeaderValue::from_str(&format!("Bearer {token}"))?;
    auth.set_sensitive(true);
    request
        .headers_mut()
        .insert(axum::http::header::AUTHORIZATION, auth);
    let tcp = TcpStream::connect((host, port)).await?;
    let sni = rustls::pki_types::ServerName::try_from(host.to_owned())?;
    let tls = TlsConnector::from(config).connect(sni, tcp).await?;
    let limits = WebSocketConfig::default()
        .max_message_size(Some(LIMIT))
        .max_frame_size(Some(LIMIT));
    let (ws, _) = tokio_tungstenite::client_async_with_config(request, tls, Some(limits)).await?;
    Ok(ws)
}

pub async fn open(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    Query(q): Query<RemoteQuery>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
    AdminUser(user): AdminUser,
) -> Result<Response, ApiError> {
    if !state.full_host_access
        || user.id == 0
        || !headers.contains_key("origin")
        || headers.contains_key("authorization")
    {
        return Err(ApiError::forbidden("Linux administrator session required"));
    }
    q.validate()
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let ip = client_ip(&headers);
    let target = format!("node:{id}:{}:{}", q.kind, q.container);
    if !still_authorized(&state, &headers, user.id, id, &q.binding) {
        return Err(ApiError::forbidden("node enrollment is no longer current"));
    }
    let remote = match timeout(Duration::from_secs(12), connect(&state, id, &q)).await {
        Ok(Ok(socket)) => socket,
        _ => {
            state
                .db
                .log_operation("node", "terminal", &target, &user.username, &ip, "failed");
            return Err(ApiError::bad_request("remote terminal unavailable"));
        }
    };
    Ok(ws
        .max_message_size(LIMIT)
        .on_upgrade(move |socket| async move {
            state
                .db
                .log_operation("node", "terminal", &target, &user.username, &ip, "started");
            bridge(socket, remote, || {
                still_authorized(&state, &headers, user.id, id, &q.binding)
            })
            .await;
            state.db.log_operation(
                "node",
                "terminal_closed",
                &target,
                &user.username,
                &ip,
                "success",
            );
        }))
}

async fn bridge(
    mut browser: WebSocket,
    mut agent: RemoteSocket,
    authorized: impl Fn() -> bool + Send,
) {
    if !authorized() {
        return;
    }
    let mut check = tokio::time::interval(Duration::from_secs(5));
    let wait = Duration::from_secs(10);
    let mut heartbeat = tokio::time::interval(Duration::from_secs(25));
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _=check.tick()=>{if !authorized(){break;}}
            _=heartbeat.tick()=>{
                if !matches!(timeout(wait,browser.send(Message::Ping(Default::default()))).await,Ok(Ok(()))){break;}
                if !matches!(timeout(wait,agent.send(Wire::Ping(Default::default()))).await,Ok(Ok(()))){break;}
            }
            msg=browser.next()=>{
                let msg=match msg{
                    Some(Ok(Message::Binary(bytes)))=>Wire::Binary(bytes),
                    Some(Ok(Message::Text(text)))=>Wire::Text(text.to_string().into()),
                    Some(Ok(Message::Ping(_) | Message::Pong(_)))=>continue,
                    _=>break,
                };
                if !matches!(timeout(wait,agent.send(msg)).await,Ok(Ok(()))){break;}
            }
            msg=agent.next()=>{
                let msg=match msg{
                    Some(Ok(Wire::Binary(bytes)))=>Message::Binary(bytes),
                    Some(Ok(Wire::Text(text)))=>Message::Text(text.to_string().into()),
                    Some(Ok(Wire::Ping(_) | Wire::Pong(_)))=>continue,
                    _=>break,
                };
                if !matches!(timeout(wait,browser.send(msg)).await,Ok(Ok(()))){break;}
            }
        }
    }
}
