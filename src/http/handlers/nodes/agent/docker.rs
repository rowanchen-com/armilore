//! The controller owns task progress. Each network call re-checks the administrator
//! and the original enrollment, even when a batch spans a credential rotation.
use super::{NodeRpcRequest, dispatch_rpc};
use crate::docker::Action;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::state::AppState;
use crate::tasks::{Cancelled, Control};
use anyhow::{Context, Result};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde_json::json;

pub(super) fn enqueue(
    state: AppState,
    node: i64,
    username: String,
    headers: HeaderMap,
    ip: String,
    req: NodeRpcRequest,
) -> ApiResult {
    if req.binding.is_empty() {
        return Err(ApiError::bad_request(
            "select an enrolled node with stored credentials",
        ));
    }
    let action: Action = serde_json::from_value(req.params.clone())
        .map_err(|_| ApiError::bad_request("invalid Docker operation"))?;
    action
        .validate_remote(&req.method, true)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let target = action.task_target();
    let task = crate::catalog::runner::queue::action(
        &state.db,
        &format!("node:{node}:docker"),
        &action.action,
        &target,
    )?
    .ok_or_else(|| ApiError::bad_request("a Docker operation is already running on this node"))?;
    let job = Job {
        state,
        node,
        username,
        headers,
        ip,
        task,
    };
    tokio::spawn(async move {
        let result = job.run(req, &action).await;
        let (status, output) = match result {
            Ok(output) => (action.completed_status(&output), output),
            Err(error) if error.is::<Cancelled>() => ("cancelled", format!("{error:#}")),
            Err(error) => ("failed", format!("{error:#}")),
        };
        if let Err(e)=job.state.db.with_conn(|c|{
            c.execute("UPDATE tasks SET status=?1,output=?2,finished_at=?3 WHERE id=?4 AND status='running'",
                params![status,output,Timestamp::now().as_second(),task])?;
            Ok(())
        }){tracing::error!("finalize remote Docker task {task}: {e}");}
    });
    ok_value(json!({"data":{"id":task,"status":"running","target":target}}))
}

struct Job {
    state: AppState,
    node: i64,
    username: String,
    headers: HeaderMap,
    ip: String,
    task: i64,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Reply {
    Output(String),
    Error(String),
}

impl Job {
    async fn call(&self, req: NodeRpcRequest) -> Result<Reply> {
        let res = dispatch_rpc(
            &self.state,
            self.node,
            &self.username,
            &self.headers,
            &self.ip,
            req,
        )
        .await
        .map_err(|e| anyhow::anyhow!("{}", e.message))?;
        serde_json::from_value(res["data"].clone()).context("invalid Docker operation result")
    }

    async fn monitor(&self, binding: String, transfer_id: String, kind: &str) {
        let mut previous = String::new();
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            let request = NodeRpcRequest {
                method: "docker.detail".into(),
                binding: binding.clone(),
                params: json!({"kind":kind,"target":transfer_id}),
            };
            let Ok(Reply::Output(output)) = self.call(request).await else {
                // A failed progress read does not establish a failed command.
                return;
            };
            if !output.is_empty() && output != previous {
                previous = output.clone();
                crate::docker::record_progress(&self.state.db, self.task, output);
            }
        }
    }

    async fn run(&self, mut req: NodeRpcRequest, action: &Action) -> Result<String> {
        if !action.action.starts_with("batch.") {
            let reply = if let Some(kind) = action.progress_kind() {
                let transfer_id = uuid::Uuid::new_v4().to_string();
                req.params["transfer_id"] = json!(transfer_id);
                let binding = req.binding.clone();
                let operation = self.call(req);
                tokio::pin!(operation);
                tokio::select! {
                    result=&mut operation=>result?,
                    _=self.monitor(binding,transfer_id,kind)=>operation.await?,
                }
            } else {
                self.call(req).await?
            };
            return match reply {
                Reply::Output(output) => Ok(output),
                Reply::Error(reason) => Err(anyhow::Error::msg(reason)),
            };
        }
        // A remote command may already have reached the daemon. Wait for its
        // actual result, then honor cancellation before sending another one.
        if crate::docker::replacement_batch(&action.action) {
            let binding = req.binding.as_str();
            return action
                .run_updates(&self.state.db, self.task, |params| async move {
                    let member = NodeRpcRequest {
                        method: "docker.manage".into(),
                        binding: binding.to_owned(),
                        params,
                    };
                    match self.call(member).await? {
                        Reply::Output(data) => Ok(data),
                        Reply::Error(reason) => Err(anyhow::Error::msg(reason)),
                    }
                })
                .await;
        }
        let _control = Control::register(self.task)?;
        action
            .run_batch(&self.state.db, self.task, |op, id| {
                self.item(&req.binding, op, id)
            })
            .await
    }

    async fn item(&self, binding: &str, action: &str, id: String) -> Result<Option<String>> {
        let req = NodeRpcRequest {
            method: "docker.manage".into(),
            binding: binding.to_owned(),
            params: json!({"action":action,"target":id,"confirm":id}),
        };
        Ok(match self.call(req).await? {
            Reply::Output(_) => None,
            Reply::Error(reason) => Some(reason),
        })
    }
}
