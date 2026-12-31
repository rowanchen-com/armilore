//! Typed Docker Engine requests over the selected node's Unix socket.
//! Keep raw container configurations and image metadata out of argv and task logs.
use super::{hex_id, run, valid_name};
use anyhow::{Context, Result, ensure};
use hyper::Method;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub(super) fn healthy(item: &Value) -> bool {
    match item["State"]["Health"]["Status"].as_str() {
        Some("healthy") => true,
        // A configured probe without a result is still pending.
        None | Some("none") => matches!(
            item["Config"]["Healthcheck"]["Test"][0].as_str(),
            None | Some("NONE")
        ),
        _ => false,
    }
}

pub(super) struct Engine {
    socket: PathBuf,
    prefix: String,
}

impl Engine {
    pub(super) async fn connect() -> Result<Self> {
        let host = run(
            &[
                "context",
                "inspect",
                "--format",
                "{{.Endpoints.docker.Host}}",
            ],
            8,
            4096,
        )
        .await?;
        let socket = PathBuf::from(
            host.strip_prefix("unix://")
                .context("this operation requires a local Docker socket on the selected node")?,
        );
        ensure!(socket.is_absolute(), "invalid Docker socket path");
        let (_, version) = exchange(&socket, Method::GET, "/version", None).await?;
        let minor = version["ApiVersion"]
            .as_str()
            .and_then(|s| s.strip_prefix("1."))
            .and_then(|n| n.parse::<u16>().ok())
            .context("unknown Docker Engine API")?;
        ensure!(
            minor >= 44,
            "this operation requires Docker Engine API 1.44 or later"
        );
        Ok(Self {
            socket,
            prefix: format!("/v1.{}", minor.min(51)),
        })
    }

    async fn read_inventory(&self, path: &str) -> Result<Value> {
        let (status, data) = exchange(
            &self.socket,
            Method::GET,
            &format!("{}{path}", self.prefix),
            None,
        )
        .await?;
        ensure!(status == 200, "Docker inventory unavailable");
        Ok(data)
    }

    pub(super) async fn volume(&self, name: &str) -> Result<Value> {
        ensure!(valid_name(name), "invalid volume name");
        let item = self.read_inventory(&format!("/volumes/{name}")).await?;
        ensure!(item["Name"] == name, "Docker volume not found");
        Ok(item)
    }

    pub(super) async fn volumes(&self, measure: bool) -> Result<Vec<Value>> {
        let path = if measure {
            "/system/df?type=volume"
        } else {
            "/volumes"
        };
        let mut data = self.read_inventory(path).await?;
        ensure!(
            data["Warnings"].as_array().is_none_or(Vec::is_empty),
            "incomplete Docker volume inventory"
        );
        match data.get_mut("Volumes").map(Value::take) {
            Some(Value::Array(list)) => Ok(list),
            Some(Value::Null) => Ok(Vec::new()),
            _ => anyhow::bail!("unexpected Docker volume inventory"),
        }
    }

    pub(super) async fn containers(&self) -> Result<Vec<Value>> {
        match self.read_inventory("/containers/json?all=1").await? {
            Value::Array(list) => Ok(list),
            _ => anyhow::bail!("unexpected Docker container inventory"),
        }
    }

    pub(super) async fn networks(&self) -> Result<Vec<Value>> {
        match self.read_inventory("/networks").await? {
            Value::Array(list) => Ok(list),
            _ => anyhow::bail!("unexpected Docker network inventory"),
        }
    }

    pub(super) async fn create_bridge(&self, name: &str, labels: Value) -> Result<()> {
        // Omit IPAM so the daemon selects an available subnet from its own pools.
        let (code, result) = exchange(
            &self.socket,
            Method::POST,
            &format!("{}/networks/create", self.prefix),
            Some(json!({"Name":name,"Driver":"bridge","Labels":labels})),
        )
        .await?;
        ensure!(
            code == 201 && result["Id"].as_str().is_some_and(hex_id),
            "Docker did not confirm bridge creation"
        );
        Ok(())
    }

    pub(super) async fn find(&self, id: &str) -> Result<Option<Value>> {
        ensure!(valid_name(id), "invalid container identity");
        let (status, item) = exchange(
            &self.socket,
            Method::GET,
            &format!("{}/containers/{id}/json", self.prefix),
            None,
        )
        .await?;
        if status == 404 {
            return Ok(None);
        }
        ensure!(
            item["Id"].as_str().is_some_and(hex_id) && (!hex_id(id) || item["Id"] == id),
            "unexpected container identity"
        );
        Ok(Some(item))
    }

    pub(super) async fn inspect(&self, id: &str) -> Result<Value> {
        self.find(id).await?.context("container no longer exists")
    }

    pub(super) async fn image_id(&self, reference: &str) -> Result<Option<String>> {
        self.image_details(reference)
            .await?
            .as_ref()
            .map(image_id)
            .transpose()
    }

    pub(super) async fn image_details(&self, reference: &str) -> Result<Option<Value>> {
        ensure!(super::image(reference), "invalid image reference");
        let (status, data) = exchange(
            &self.socket,
            Method::GET,
            &format!("{}/images/{reference}/json", self.prefix),
            None,
        )
        .await?;
        if status == 404 {
            return Ok(None);
        }
        Ok(Some(data))
    }

    // Commit first so the caller can recheck tag availability after copying layers.
    pub(super) async fn commit(
        &self,
        id: &str,
        pause: bool,
        author: &str,
        comment: &str,
    ) -> Result<String> {
        use crate::ops::uri::component as encode;
        ensure!(hex_id(id), "expected a full container ID");
        let path = format!(
            "{}/commit?container={id}&pause={pause}&author={}&comment={}",
            self.prefix,
            encode(author),
            encode(comment)
        );
        let (status, result) = exchange(&self.socket, Method::POST, &path, Some(json!({}))).await?;
        ensure!(status == 201, "Docker did not confirm image creation");
        image_id(&result)
    }

    pub(super) async fn tag_new(&self, id: &str, reference: &str) -> Result<()> {
        use crate::ops::uri::component as encode;
        ensure!(
            id.strip_prefix("sha256:").is_some_and(hex_id),
            "invalid image ID"
        );
        let (repo, tag) = reference.rsplit_once(':').context("missing image tag")?;
        ensure!(
            self.image_id(reference).await?.is_none(),
            "the target tag is already in use"
        );
        let path = format!(
            "{}/images/{id}/tag?repo={}&tag={}",
            self.prefix,
            encode(repo),
            encode(tag)
        );
        let (status, _) = exchange(&self.socket, Method::POST, &path, None).await?;
        ensure!(
            status == 201 && self.image_id(reference).await?.as_deref() == Some(id),
            "the image tag could not be verified"
        );
        Ok(())
    }

    pub(super) async fn create(&self, name: &str, config: Value) -> Result<String> {
        ensure!(valid_name(name), "invalid staging name");
        let (status, result) = exchange(
            &self.socket,
            Method::POST,
            &format!("{}/containers/create?name={name}", self.prefix),
            Some(config),
        )
        .await?;
        ensure!(status == 201, "Docker could not create the container");
        Ok(result["Id"]
            .as_str()
            .filter(|id| hex_id(id))
            .context("missing new container ID")?
            .to_string())
    }

    async fn post(&self, id: &str, operation: &str, body: Option<Value>) -> Result<()> {
        ensure!(hex_id(id), "expected a full container ID");
        let (status, _) = exchange(
            &self.socket,
            Method::POST,
            &format!("{}/containers/{id}/{operation}", self.prefix),
            body,
        )
        .await?;
        ensure!(
            (200..300).contains(&status) || status == 304,
            "Docker could not change the container"
        );
        Ok(())
    }

    pub(super) async fn rename(&self, id: &str, name: &str) -> Result<()> {
        ensure!(valid_name(name), "invalid container name");
        self.post(id, &format!("rename?name={name}"), None)
            .await
            .context("rename container")
    }

    pub(super) async fn start(&self, id: &str) -> Result<()> {
        self.post(id, "start", None)
            .await
            .context("start container")
    }

    pub(super) async fn stop(&self, id: &str) -> Result<()> {
        self.post(id, "stop", None).await.context("stop container")
    }

    pub(super) async fn restart_policy(&self, id: &str, policy: &Value) -> Result<()> {
        self.post(id, "update", Some(json!({"RestartPolicy":policy})))
            .await
            .context("set restart policy")
    }

    pub(super) async fn remove_stopped(&self, id: &str) -> Result<()> {
        ensure!(hex_id(id), "expected a full container ID");
        let (status, _) = exchange(
            &self.socket,
            Method::DELETE,
            &format!("{}/containers/{id}?v=false&force=false", self.prefix),
            None,
        )
        .await?;
        ensure!(
            matches!(status, 204 | 404),
            "Docker could not remove the stopped container"
        );
        Ok(())
    }
}

fn image_id(data: &Value) -> Result<String> {
    let id = data["Id"].as_str().context("missing Docker image ID")?;
    ensure!(
        id.strip_prefix("sha256:").is_some_and(hex_id),
        "invalid Docker image ID"
    );
    Ok(id.to_owned())
}

async fn exchange(
    socket: &Path,
    method: Method,
    path: &str,
    data: Option<Value>,
) -> Result<(u16, Value)> {
    use axum::body::Body;
    use http_body_util::BodyExt;
    use hyper_util::rt::TokioIo;
    use tokio::{
        net::UnixStream,
        time::{Duration, timeout},
    };

    let limit = if path.ends_with("/stop") {
        crate::docker::STOP_REQUEST_SECONDS
    } else if path.contains("/commit?") {
        900
    } else {
        30
    };
    timeout(Duration::from_secs(limit), async {
        let io = TokioIo::new(UnixStream::connect(socket).await?);
        let (mut client, connection) = hyper::client::conn::http1::handshake(io).await?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        let bytes = data
            .as_ref()
            .map(serde_json::to_vec)
            .transpose()?
            .unwrap_or_default();
        let request = hyper::Request::builder()
            .method(method)
            .uri(path)
            .header("host", "localhost")
            .header("connection", "close")
            .header("content-type", "application/json")
            .body(Body::from(bytes))?;
        let mut response = client.send_request(request).await?;
        let status = response.status().as_u16();
        // A daemon error can include user-supplied container configuration.
        if status == 404 || status == 304 {
            return Ok((status, Value::Null));
        }
        ensure!(
            response.status().is_success(),
            "Docker Engine request failed (HTTP {status})"
        );
        let mut body = Vec::new();
        while let Some(frame) = response.body_mut().frame().await {
            if let Some(chunk) = frame?.data_ref() {
                ensure!(
                    body.len() + chunk.len() <= 4 * 1024 * 1024,
                    "Docker response too large"
                );
                body.extend_from_slice(chunk);
            }
        }
        let value = if body.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&body)?
        };
        Ok((status, value))
    })
    .await
    .context("Docker Engine did not confirm the operation in time")?
}
