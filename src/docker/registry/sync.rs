use super::{
    HUB, Layout, Registry, Store, address, config, credential_field, valid_password, valid_username,
};
use crate::http_client::{self, HttpRequest};
use anyhow::{Result, ensure};
use std::time::Duration;

async fn probe(registry: &Registry) -> Result<()> {
    let target = match registry.download_url.as_str() {
        HUB => "registry-1.docker.io",
        host => host,
    };
    // Both public and private registries may issue a bearer challenge here.
    // Send no credentials and never follow a redirect to another origin.
    let mut request = HttpRequest::new("GET", format!("{}://{target}/v2/", registry.protocol));
    request.timeout_secs = 8;
    request.max_response_bytes = 64 * 1024;
    let response = tokio::time::timeout(Duration::from_secs(10), http_client::send(&request))
        .await
        .map_err(|_| anyhow::anyhow!("registry connection timed out"))?
        .map_err(|_| {
            anyhow::anyhow!("cannot connect to the registry over the selected protocol")
        })?;
    let version = response
        .header("docker-distribution-api-version")
        .is_some_and(|v| v.eq_ignore_ascii_case("registry/2.0"));
    let reachable = match response.status {
        200 => {
            version
                || response.body.is_empty()
                || serde_json::from_slice::<serde_json::Value>(&response.body)
                    .is_ok_and(|v| v.is_object())
        }
        401 => version || response.header("www-authenticate").is_some(),
        _ => false,
    };
    ensure!(reachable, "registry V2 endpoint unavailable");
    Ok(())
}

pub(super) async fn check(registry: &Registry, layout: &Layout, encrypted: &str) -> Result<()> {
    let host = registry.download_url.as_str();
    ensure!(
        address(host).as_deref() == Some(host)
            && (registry.protocol == "https" || (registry.protocol == "http" && host != HUB)),
        "invalid registry address"
    );
    probe(registry).await?;
    if registry.auth_enabled {
        ensure!(
            !encrypted.is_empty(),
            "enter credentials before synchronizing an external Docker login"
        );
        let field = credential_field(&registry.protocol, host, &registry.username);
        let password = Store::Registry
            .open(layout, registry.id, &field, encrypted)
            .map_err(|_| anyhow::anyhow!("cannot unlock registry credentials"))?;
        ensure!(
            valid_username(&registry.username) && valid_password(&password),
            "invalid registry credentials"
        );
        config::login(host, &registry.username, &password).await?;
    }
    Ok(())
}
