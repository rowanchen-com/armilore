//! Service-scoped image rollouts for panel-owned projects. No "down", builds,
//! dependency starts, orphan cleanup or implicit scaling in this path.
mod journal;
pub(in crate::docker) mod protection;
mod switch;

use super::{
    Action, Layout, ProjectDocument, history, invoke, members, project_file, project_name,
    valid_name,
};
use crate::docker::{
    engine::Engine,
    hex_id,
    images::check::{self, Fingerprint},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ticket {
    project: String,
    service: String,
    ids: Vec<String>,
    image: String,
    old_id: String,
    original_binding: String,
    target: String,
    new_id: String,
    proof: Fingerprint,
    previous: ProjectDocument,
    before_hash: String,
    after_hash: String,
    switching: bool,
}

pub(super) fn recovery(layout: &Layout, project: &str) -> Result<Value> {
    match journal::load(layout, project)? {
        Some(ticket) => ticket.response(),
        None => Ok(Value::Null),
    }
}

pub(super) fn validate(req: &Action) -> Result<()> {
    ensure!(
        valid_name(&req.value) && req.confirm == req.value && hex_id(&req.revision),
        "confirm the service name and review the image again"
    );
    ensure!(
        !req.replica_only
            && req.targets.is_empty()
            && req.yaml.is_empty()
            && req.dotenv.is_none()
            && !req.remove_dotenv
            && req.env_revision.is_none()
            && !req.pull_always,
        "unexpected Compose update options"
    );
    Ok(())
}

struct Review {
    result: Value,
    ticket: Option<Ticket>,
}

// Read only projected fields into the review. Compose config also contains
// resolved environment values and must never be returned or written to a task.
async fn review(engine: &Engine, file: &Path, project: &str, service: &str) -> Result<Review> {
    ensure!(
        project_name(project) && valid_name(service),
        "invalid Compose service"
    );
    let previous = ProjectDocument::load(file)?;
    let ids = members::replica_ids(project, service, file).await?;
    let first = ids.first().context("no service replicas")?;
    let check = check::container(first, Some(engine)).await?;
    let mut result = json!({"check":check,"count":ids.len()});
    if !matches!(check["state"].as_str(), Some("version" | "changed")) {
        if matches!(check["state"].as_str(), Some("current" | "pinned")) {
            for id in ids.iter().skip(1) {
                let item = engine.inspect(id).await?;
                ensure!(
                    item["Image"] == check["image_id"] && item["Config"]["Image"] == check["image"],
                    "service replicas use different images; review the service list"
                );
            }
        }
        return Ok(Review {
            result,
            ticket: None,
        });
    }
    let source = check["image"]
        .as_str()
        .context("missing source reference")?;
    let old_id = check["image_id"]
        .as_str()
        .context("missing source image ID")?;
    let target = check["target"]
        .as_str()
        .context("missing target reference")?;
    let proof: Fingerprint = serde_json::from_value(check["fingerprint"].clone())?;
    ensure!(
        proof.valid() && check::split(source).0 == check::split(target).0,
        "invalid image recommendation"
    );

    let resolved = invoke(
        file,
        &file.with_file_name(".env"),
        project,
        &["config", "--format", "json", service],
    )
    .await?;
    let model: Value = serde_json::from_str(&resolved)
        .map_err(|_| anyhow::anyhow!("could not read Compose service model"))?;
    let config = &model["services"][service];
    let next = previous.update_image(service, source, target);
    if !config["build"].is_null() || config["image"] != source || next.is_err() {
        result["manual"] = json!(true);
        return Ok(Review {
            result,
            ticket: None,
        });
    }
    let next = next?;
    let before_hash = previous.service_hash(file, project, service).await?;
    let after_hash = if previous == next {
        before_hash.clone()
    } else {
        next.service_hash(file, project, service).await?
    };
    // An earlier pull or another project may have already advanced a shared tag.
    // Bind this exact state into the review and preserve it on recovery.
    let original_binding = engine
        .image_id(source)
        .await?
        .context("missing local service image tag")?;
    ensure!(
        original_binding == old_id || (source == target && proof.matches_id(&original_binding)),
        "the local tag points to an unrelated image; review local images first"
    );
    let ticket = Ticket {
        project: project.into(),
        service: service.into(),
        ids,
        image: source.into(),
        old_id: old_id.into(),
        original_binding,
        target: target.into(),
        new_id: String::new(),
        proof,
        previous,
        before_hash,
        after_hash,
        switching: false,
    };
    ticket.verify_source(engine, file).await?;
    result["revision"] = json!(ticket.revision()?);
    Ok(Review {
        result,
        ticket: Some(ticket),
    })
}

pub(in crate::docker) async fn preview(
    layout: &Layout,
    project: &str,
    service: &str,
) -> Result<Value> {
    let file = project_file(&layout.docker_dir.join("compose"), project)?;
    ensure!(
        journal::load(layout, project)?.is_none(),
        "resolve the interrupted service update first"
    );
    let engine = Engine::connect().await?;
    Ok(review(&engine, &file, project, service).await?.result)
}

fn confirmed(layout: &Layout, req: &Action) -> Result<Ticket> {
    let ticket = journal::load(layout, &req.target)?.context("no interrupted service update")?;
    ensure!(
        ticket.revision()? == req.revision && ticket.service == req.value,
        "the recovery record changed"
    );
    Ok(ticket)
}

// Dismissing touches only our own checkpoint, even when the project is now external.
pub(super) fn dismiss(layout: &Layout, req: &Action) -> Result<String> {
    confirmed(layout, req)?.clear(layout)?;
    Ok(format!("{} {} / {}", req.action, req.target, req.value))
}

pub(super) async fn execute(
    layout: &Layout,
    file: &Path,
    req: &Action,
    publish: &(dyn Fn(String) + Sync),
) -> Result<String> {
    if req.action == "compose.recover" {
        let ticket = confirmed(layout, req)?;
        publish("compose.reverting".into());
        ticket.restore(&Engine::connect().await?, file).await?;
        ticket.clear(layout)?;
        return Ok(format!("{} {} / {}", req.action, req.target, req.value));
    }
    ensure!(
        req.action == "compose.rollout" && journal::load(layout, &req.target)?.is_none(),
        "resolve the interrupted service update first"
    );
    publish("compose.validating".into());
    let engine = Engine::connect().await?;
    let mut ticket = review(&engine, file, &req.target, &req.value)
        .await?
        .ticket
        .context("no update available; check the service again")?;
    ensure!(
        ticket.revision()? == req.revision,
        "service or registry changed; review the update again"
    );
    protection::image(layout, &ticket.image).await?;
    if ticket.image != ticket.target {
        protection::image(layout, &ticket.target).await?;
    }
    publish("image.pull".into());
    ticket.pull(&engine).await?;
    // Pulls may take minutes. Re-read identity, replica set, state and
    // resolved environment before writing even the first project byte.
    ticket.verify_source(&engine, file).await?;
    history::record(layout, &ticket.project, "deploy", &ticket.previous)?;
    ticket.save(layout)?;
    publish("compose.deploying".into());
    if let Err(error) = ticket.deploy(layout, &engine, file).await {
        publish("compose.reverting".into());
        if let Err(restore) = ticket.restore(&engine, file).await {
            anyhow::bail!(
                "service update failed: {error}. Recovery not confirmed: {restore}. Review the service recovery record"
            );
        }
        ticket.clear(layout)?;
        anyhow::bail!("service update failed; original service verified: {error}");
    }
    ticket.clear(layout)?;
    Ok(format!(
        "{} / {}: {} → {} ({})",
        ticket.project, ticket.service, ticket.image, ticket.target, ticket.new_id
    ))
}
