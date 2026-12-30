//! Master-side mTLS RPC client for communicating with enrolled remote `armilore agent` nodes.

use crate::http_client::{self, HttpRequest};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

pub async fn call_node_rpc(
    endpoint: &str,
    ca_pem: &str,
    client_cert_pem: &str,
    client_key_pem: &str,
    token: &str,
    method: &str,
    params: Value,
) -> Result<Value> {
    let base = endpoint.trim().trim_end_matches('/');
    let url = if base.ends_with("/agent/v1/rpc") {
        base.to_string()
    } else {
        format!("{base}/agent/v1/rpc")
    };
    let long_operation = matches!(
        params["action"].as_str(),
        Some(
            "image.load"
                | "image.save"
                | "container.commit"
                | "container.replace"
                | "container.rollback"
                | "container.finish"
                | "volume.switch"
                | "volume.backup"
                | "volume.restore"
                | "volume.verify"
        )
    );
    let body = serde_json::to_vec(&json!({ "method": method, "params": params }))?;
    let mut req = HttpRequest::new("POST", url)
        .header("Content-Type", "application/json")
        .header("Authorization", format!("Bearer {}", token.trim()))
        .body(body);
    req.timeout_secs = match method {
        // Include archive checksum and snapshot time, or the full cutover and rollback.
        "docker.manage" if long_operation => 2150,
        "docker.compose"
            if matches!(
                params["action"].as_str(),
                Some("compose.rollout" | "compose.recover")
            ) =>
        {
            1800
        }
        "docker.compose" | "docker.manage" => 970,
        "firewall.status" | "firewall.create" | "firewall.delete" | "firewall.restore"
        | "firewall.forget" | "service.control" | "docker.action" => 75,
        "docker.detail" if params["kind"] == "compose_rollout" => 150,
        "docker.detail"
            if matches!(
                params["kind"].as_str(),
                Some("image_check" | "volume_sizes")
            ) =>
        {
            60
        }
        "docker.list" | "docker.detail" => 30,
        "docker.files" => 90,
        _ => 15,
    };

    let resp = http_client::send_mtls(&req, ca_pem, client_cert_pem, client_key_pem).await?;
    let parsed: Value = serde_json::from_slice(&resp.body)
        .with_context(|| format!("invalid JSON from agent (HTTP {})", resp.status))?;
    ensure!(
        resp.status == 200 && parsed["ok"].as_bool() == Some(true),
        "agent RPC '{}' failed (HTTP {}): {}",
        method,
        resp.status,
        parsed["error"].as_str().unwrap_or("unknown error")
    );
    Ok(parsed["data"].clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::{pki, server};
    use crate::auth::sha256_hex;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn master_agent_mtls_rpc_roundtrip_and_auth_enforcement() {
        let _ = crate::tls::crypto_provider().install_default();
        let bundle = pki::generate_node_mtls_bundle("test-node", "127.0.0.1").unwrap();
        let raw_token = "aagt_test_mtls_token_0123456789";

        let acceptor = server::build_mtls_acceptor(
            &bundle.ca_pem,
            &bundle.server_cert_pem,
            &bundle.server_key_pem,
        )
        .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = server::serve_on_listener(listener, acceptor, sha256_hex(raw_token)).await;
        });

        let endpoint = format!("https://{addr}");

        // 1. Valid mTLS client cert + valid token succeeds for ping, telemetry, distro
        let pong = call_node_rpc(
            &endpoint,
            &bundle.ca_pem,
            &bundle.client_cert_pem,
            &bundle.client_key_pem,
            raw_token,
            "ping",
            json!({}),
        )
        .await
        .unwrap();
        assert_eq!(pong["pong"], true);

        let telem = call_node_rpc(
            &endpoint,
            &bundle.ca_pem,
            &bundle.client_cert_pem,
            &bundle.client_key_pem,
            raw_token,
            "telemetry",
            json!({}),
        )
        .await
        .unwrap();
        assert!(telem["cpu_cores"].as_u64().unwrap_or(0) >= 1);

        // 2. Wrong bearer token rejected (HTTP 401)
        let bad_tok = call_node_rpc(
            &endpoint,
            &bundle.ca_pem,
            &bundle.client_cert_pem,
            &bundle.client_key_pem,
            "wrong-token",
            "ping",
            json!({}),
        )
        .await;
        assert!(bad_tok.is_err());

        // 3. Untrusted client certificate signed by a different CA rejected at TLS handshake
        let other_bundle = pki::generate_node_mtls_bundle("rogue", "127.0.0.1").unwrap();
        let bad_cert = call_node_rpc(
            &endpoint,
            &bundle.ca_pem,
            &other_bundle.client_cert_pem,
            &other_bundle.client_key_pem,
            raw_token,
            "ping",
            json!({}),
        )
        .await;
        assert!(bad_cert.is_err());

        handle.abort();
    }
}
