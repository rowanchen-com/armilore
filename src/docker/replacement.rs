//! Recreate a non-Compose container with a new image, configuration, or both.
mod config;
mod edits;
mod journal;
mod switch;
mod verification;

pub(super) use edits::Edits;

use super::{Action, engine::Engine, hex_id, image, run, valid_name};
use crate::config::Layout;
use anyhow::{Context, Result, bail, ensure};
use journal::{Phase, Ticket};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
#[serde(tag = "status", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Receipt {
    Deployed { image_id: String, changed: bool },
    Finished,
    Restored,
    Rejected { error: String },
}

impl Receipt {
    pub(crate) fn decode(data: &str, action: &str, expected: Option<&str>) -> Result<Self> {
        let receipt: Self = serde_json::from_str(data).context("missing deployment receipt")?;
        match &receipt {
            Self::Deployed { image_id, .. } => ensure!(
                action == "container.replace"
                    && image_id.strip_prefix("sha256:").is_some_and(hex_id)
                    && expected.is_none_or(|pin| image_id == pin),
                "unexpected image in deployment receipt"
            ),
            Self::Finished => ensure!(
                action == "container.finish",
                "unexpected acceptance receipt"
            ),
            Self::Restored => ensure!(
                action == "container.rollback",
                "unexpected rollback receipt"
            ),
            Self::Rejected { error } => ensure!(!error.trim().is_empty(), "empty deployment error"),
        }
        Ok(receipt)
    }
}

struct CheckedImage<'a> {
    id: &'a str,
    fingerprint: Option<&'a super::images::check::Fingerprint>,
}

impl CheckedImage<'_> {
    fn verify(&self, container: &Value) -> Result<()> {
        ensure!(
            container["Image"] == self.id,
            "the image tag changed during replacement"
        );
        ensure!(
            self.fingerprint
                .is_none_or(|proof| proof.matches(container)),
            "the pulled image differs from the reviewed registry manifest; check for updates again"
        );
        Ok(())
    }
}

pub(super) fn valid_ticket(revision: &str) -> bool {
    revision.len() == 32 && revision.bytes().all(|c| c.is_ascii_hexdigit())
}

pub(super) fn validate(req: &Action) -> Result<Vec<String>> {
    ensure!(
        hex_id(&req.target) && valid_name(&req.confirm),
        "confirm the container name and full ID"
    );
    if let Some(edits) = &req.reconfigure {
        edits.validate(req)?;
    } else {
        ensure!(
            req.ports.is_empty()
                && !req.publish_all
                && req.mounts.is_empty()
                && req.environment.is_empty()
                && req.volume.is_empty()
                && req.mount.is_empty()
                && req.cpus.is_none()
                && req.memory.is_none()
                && req.memory_reservation.is_none()
                && req.pids.is_none()
                && req.cpu_shares.is_none(),
            "missing container edit intent"
        );
    }
    if req.action == "container.replace" || req.volume_swap.is_some() {
        ensure!(
            hex_id(&req.revision) && image(&req.value),
            "select the new image and review the current configuration"
        );
    } else {
        ensure!(valid_ticket(&req.revision), "missing recovery ticket");
    }
    Ok(Vec::new())
}

pub(super) async fn preview(layout: &Layout, id: &str) -> Result<Value> {
    ensure!(hex_id(id), "select a container ID");
    guard(layout, id).await?;
    let engine = Engine::connect().await?;
    config::preview(&engine.inspect(id).await?)
}

pub(super) fn inventory(layout: &Layout, kind: &str, rows: &mut [Value]) -> Result<Value> {
    if kind != "containers" {
        return Ok(Value::Null);
    }
    let tickets = journal::read(layout)?;
    if !tickets.is_empty() {
        for row in rows {
            if tickets.iter().any(|ticket| ticket.protects_row(row)) {
                row["Protected"] = json!(true);
            }
        }
    }
    Ok(Value::Array(tickets.iter().map(Ticket::response).collect()))
}

pub(crate) async fn guard(layout: &Layout, target: &str) -> Result<()> {
    super::compose::rollout::protection::container(layout, target).await?;
    let tickets = journal::read(layout)?;
    if tickets.is_empty() {
        return Ok(());
    }
    // Resolve short IDs through Docker. A short name such as "db" may also
    // happen to be a prefix of a completely unrelated container's digest.
    let protected = if hex_id(target) && tickets.iter().all(|t| t.candidate.is_some()) {
        tickets.iter().any(|t| t.protects_id(target))
    } else {
        let identity = run(
            &[
                "container",
                "inspect",
                "--format",
                "{{.Id}} {{.Name}}",
                target,
            ],
            10,
            1024,
        )
        .await?;
        let (id, name) = identity
            .split_once(' ')
            .context("missing Docker container identity")?;
        ensure!(hex_id(id), "invalid Docker container identity");
        tickets
            .iter()
            .any(|t| t.protects_id(id) || t.protects_name(name.trim_start_matches('/')))
    };
    ensure!(
        !protected,
        "finish or roll back the pending image replacement first"
    );
    Ok(())
}

pub(super) async fn execute(
    layout: &Layout,
    req: &Action,
    publish: &(dyn Fn(String) + Sync),
) -> Result<String> {
    let mut history = Vec::new();
    let line = |event: &str| format!("[docker {}] {event}", jiff::Timestamp::now().as_second());
    let result = apply(layout, req, &mut |event| {
        history.push(line(event));
        publish(history.join("\n"));
    })
    .await;
    // Batch members return a machine-readable receipt to the controller. Never
    // infer the deployed image or rollback outcome from a human-readable log.
    if req.batch_member.is_some() {
        return match result {
            Ok((event, Some(id))) => Ok(serde_json::to_string(&Receipt::Deployed {
                image_id: id,
                changed: event == "container.ready",
            })?),
            Ok(("container.finished", None)) => Ok(serde_json::to_string(&Receipt::Finished)?),
            Ok(("container.restored", None)) => Ok(serde_json::to_string(&Receipt::Restored)?),
            Ok(_) => bail!("missing image receipt"),
            Err(err) => {
                let tickets = journal::read(layout)?;
                let active = tickets.iter().find(|t| t.protects_id(&req.target));
                // A failed review can only be retried when it never left the
                // reviewed ready state. A failed cutover must have rolled back.
                let resolved = if req.action == "container.replace" {
                    active.is_none()
                } else {
                    active.is_some_and(|t| matches_review(t, req))
                };
                if !resolved {
                    return Err(err.context("check the replacement recovery ticket"));
                }
                Ok(serde_json::to_string(&Receipt::Rejected {
                    error: format!("{err:#}"),
                })?)
            }
        };
    }
    match result {
        Ok((outcome, _)) => history.push(line(outcome)),
        Err(e) if history.is_empty() || e.is::<crate::tasks::Cancelled>() => return Err(e),
        Err(e) => bail!("{}\n{e:#}", history.join("\n")),
    }
    Ok(history.join("\n"))
}

fn matches_review(ticket: &Ticket, req: &Action) -> bool {
    ticket.volume_swap.is_none()
        && ticket.phase == Phase::Ready
        && ticket.original == req.target
        && ticket.revision == req.revision
        && ticket.name == req.confirm
        && ticket.image == req.value
        && req.batch_member.as_ref().is_some_and(|member| {
            member.candidate.is_some() && member.candidate == ticket.candidate
        })
}

async fn apply(
    layout: &Layout,
    req: &Action,
    publish: &mut (dyn FnMut(&'static str) + Send),
) -> Result<(&'static str, Option<String>)> {
    let engine = Engine::connect().await?;
    if req.action != "container.replace" && req.volume_swap.is_none() {
        let mut ticket = journal::read(layout)?
            .into_iter()
            .find(|t| {
                t.original == req.target && t.name == req.confirm && t.revision == req.revision
            })
            .context("this recovery ticket no longer matches")?;
        if req.batch_member.is_some() {
            ensure!(
                matches_review(&ticket, req),
                "the reviewed replacement has changed"
            );
            let candidate = ticket
                .candidate
                .as_deref()
                .context("missing replacement ID")?;
            ensure!(
                engine.find(&ticket.original).await?.is_some()
                    && engine.find(candidate).await?.is_some(),
                "replacement pair is incomplete; inspect it individually"
            );
        }
        match req.action.as_str() {
            "container.rollback" => {
                publish("container.restoring");
                ticket.restore(layout, &engine).await?;
                return Ok(("container.restored", None));
            }
            "container.finish" => {
                ticket.finish(layout, &engine).await?;
                return Ok(("container.finished", None));
            }
            _ => bail!("unexpected recovery action"),
        }
    }
    guard(layout, &req.target).await?;
    let source = engine.inspect(&req.target).await?;
    ensure!(
        config::name(&source)? == req.confirm && config::revision(&source)? == req.revision,
        "this container changed; review the configuration again"
    );
    let mut ticket = Ticket {
        original: req.target.clone(),
        volume_swap: req.volume_swap.clone(),
        candidate: None,
        name: req.confirm.clone(),
        image: req.value.clone(),
        running: source["State"]["Running"] == true,
        restart: source["HostConfig"]["RestartPolicy"].clone(),
        start_new: source["State"]["Running"] == true || req.start_after_replace,
        revision: uuid::Uuid::new_v4().simple().to_string(),
        phase: Phase::Preparing,
    };
    let keep = req.volume_swap.is_some()
        || req
            .reconfigure
            .as_ref()
            .is_some_and(|edits| edits.keep_image);
    let image = if keep {
        // Never deploy a different local image just because a mutable tag moved.
        ensure!(
            source["Config"]["Image"] == req.value,
            "original image reference changed"
        );
        let original = source["Image"]
            .as_str()
            .context("missing original image ID")?;
        if engine.image_id(&req.value).await?.as_deref() == Some(original) {
            &req.value
        } else {
            original
        }
    } else {
        req.value.as_str()
    };
    let mut spec = config::prepare(&source, image, &ticket.revision)?;
    if let Some(swap) = &req.volume_swap {
        swap.apply(&source, &mut spec["HostConfig"])?;
    }
    if let Some(edits) = &req.reconfigure {
        edits.apply(req, &source, &mut spec)?;
    }
    ensure!(
        req.reconfigure
            .as_ref()
            .is_some_and(|edits| edits.replace_ports)
            || !config::needs_ports(&spec),
        "start the original first or choose new port mappings"
    );
    if req.pull_always {
        publish("image.pull");
        run(&["pull", &req.value], 480, 128 * 1024)
            .await
            .context("pull replacement image")?;
    }
    let expected = engine
        .image_id(image)
        .await?
        .context("target image unavailable on the selected node")?;
    ensure!(
        !keep || source["Image"] == expected,
        "image tag moved; reopen the editor"
    );
    if let Some(pin) = req.batch_member.as_ref().and_then(|pin| pin.id.as_ref()) {
        ensure!(
            pin == &expected,
            "image tag changed during the batch; review the target image"
        );
    }
    let verified = CheckedImage {
        id: &expected,
        fingerprint: req
            .batch_member
            .as_ref()
            .and_then(|member| member.fingerprint.as_ref()),
    };
    if req.volume_swap.is_none()
        && req.reconfigure.is_none()
        && !req.start_after_replace
        && source["Image"] == expected
        && source["Config"]["Image"] == req.value
    {
        verified.verify(&source)?;
        return Ok(("container.current", Some(expected)));
    }
    if let Some(swap) = &ticket.volume_swap {
        swap.check(&engine, None).await?;
    }
    publish("container.preparing");
    ticket.save(layout)?;
    if let Err(e) = ticket
        .switch(layout, &engine, &source, spec, verified, publish)
        .await
    {
        if ticket.phase == Phase::Preparing
            && ticket.candidate.is_none()
            && (e.is::<tokio::time::error::Elapsed>() || e.is::<hyper::Error>())
        {
            bail!(
                "creation not confirmed; original untouched. Check the recovery ticket before retrying: {e:#}"
            );
        }
        let preparing = ticket.phase == Phase::Preparing;
        publish("container.restoring");
        match ticket.restore(layout, &engine).await {
            Ok(()) if preparing => bail!("replacement failed before cutover: {e:#}"),
            Ok(()) => bail!("replacement failed; original restored: {e:#}"),
            Err(recovery) => bail!(
                "replacement failed: {e:#}. Recovery not confirmed: {recovery:#}. Original ID: {}",
                ticket.original
            ),
        }
    }
    Ok(("container.ready", Some(expected)))
}
