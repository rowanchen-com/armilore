//! Commit one reviewed container to a new local tag. No registry push.
use super::{Action, archive, check_tag, digest, hex_id, valid_name};
use crate::{
    config::Layout,
    docker::{engine::Engine, replacement},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::collections::BTreeSet;

pub(super) fn validate(req: &Action) -> Result<()> {
    ensure!(
        hex_id(&req.target)
            && hex_id(&req.revision)
            && valid_name(&req.confirm)
            && req.targets.is_empty(),
        "review the source container before saving"
    );
    check_tag(&req.value)?;
    let opts = &req.image_options;
    ensure!(
        opts.author.chars().count() <= 128
            && opts.comment.chars().count() <= 512
            && !opts
                .author
                .chars()
                .chain(opts.comment.chars())
                .any(char::is_control),
        "invalid image author or comment"
    );
    if !opts.filename.is_empty() || !opts.path.is_empty() {
        opts.validate_archive()?;
    }
    Ok(())
}

async fn source(engine: &Engine, id: &str) -> Result<Value> {
    let item = engine.inspect(id).await?;
    let name = item["Name"]
        .as_str()
        .and_then(|s| s.strip_prefix('/'))
        .filter(|name| valid_name(name))
        .context("missing container name")?;
    let state = item["State"]["Status"]
        .as_str()
        .context("missing container state")?;
    ensure!(
        matches!(state, "running" | "exited" | "created" | "paused"),
        "container is transitioning; refresh and try again"
    );
    let config = &item["Config"];
    let mut paths = BTreeSet::new();
    for mount in item["Mounts"].as_array().into_iter().flatten().chain(
        item["HostConfig"]["Mounts"]
            .as_array()
            .into_iter()
            .flatten(),
    ) {
        if let Some(path) = mount["Destination"]
            .as_str()
            .or_else(|| mount["Target"].as_str())
        {
            paths.insert(path);
        }
    }
    if let Some(temp) = item["HostConfig"]["Tmpfs"].as_object() {
        paths.extend(temp.keys().map(String::as_str));
    }
    let revision = crate::auth::sha256_hex(serde_json::to_vec(&json!([
        id,
        name,
        state,
        item["State"]["StartedAt"],
        item["RestartCount"],
        item["Image"],
        config,
        paths
    ]))?);
    // Do not return environment entries, labels, mount sources or commands.
    Ok(json!({
        "name":name,"state":state,"image":config["Image"],"revision":revision,
        "mounts":paths,"variables":config["Env"].as_array().map_or(0,Vec::len)
    }))
}

pub(in crate::docker) async fn preview(
    layout: &Layout,
    id: &str,
    reference: &str,
) -> Result<Value> {
    ensure!(hex_id(id), "select a full container ID");
    replacement::guard(layout, id).await?;
    let engine = Engine::connect().await?;
    if reference.is_empty() {
        return source(&engine, id).await;
    }
    check_tag(reference)?;
    Ok(json!({"available":engine.image_id(reference).await?.is_none()}))
}

pub(crate) fn status(output: &str) -> &'static str {
    let result = output
        .strip_prefix("[docker commit] ")
        .and_then(|data| serde_json::from_str::<Value>(data).ok())
        .filter(|data| data["id"].as_str().is_some_and(digest));
    match result {
        Some(data) if data["tagged"] == true && data["error"].is_null() => "success",
        Some(_) => "partial",
        _ => "failed",
    }
}

pub(super) async fn execute(
    req: &Action,
    layout: &Layout,
    remote: bool,
    publish: &(dyn Fn(String) + Sync),
) -> Result<String> {
    let opts = &req.image_options;
    let tag = req.value.as_str();
    replacement::guard(layout, &req.target).await?;
    let output = if opts.filename.is_empty() {
        None
    } else {
        Some(archive::destination(
            layout,
            &opts.path,
            &opts.filename,
            remote,
        )?)
    };
    let engine = Engine::connect().await?;
    ensure!(
        engine.image_id(tag).await?.is_none(),
        "target tag already exists; choose a new tag"
    );
    let plan = source(&engine, &req.target).await?;
    ensure!(
        plan["name"] == req.confirm && plan["revision"] == req.revision,
        "source container changed; review it again"
    );
    let pause = plan["state"] == "running" && opts.pause.unwrap_or(true);
    let event = |name: &str| format!("[docker {}] {name}", jiff::Timestamp::now().as_second());
    publish(event("container.commit"));
    let id = engine
        .commit(&req.target, pause, &opts.author, &opts.comment)
        .await?;
    // The image already exists. Retain its ID even when tagging or archiving
    // fails, so the operator can finish without pausing the container again.
    let mut report = json!({"id":id,"tag":tag,"tagged":false});
    if let Err(err) = engine.tag_new(&id, tag).await {
        report["error"] = json!(err.to_string());
    } else {
        report["tagged"] = json!(true);
        if let Some(path) = output {
            let saving = event("image.save");
            publish(format!("{saving}\n{id}"));
            let progress = |bytes| publish(format!("{saving}\n{id}\n{bytes}"));
            match archive::save(&path, tag, Some(&id), &progress).await {
                Ok(archive) => {
                    report["archive"] = json!(archive.path);
                    report["archive_sha256"] = json!(archive.sha256);
                    report["archive_revision"] = json!(archive.revision);
                    report["archive_bytes"] = json!(archive.bytes);
                }
                Err(err) => report["error"] = json!(err.to_string()),
            }
        }
    }
    Ok(format!("[docker commit] {report}"))
}
