//! Docker owns the mount namespace and tar extraction. Create a stopped
//! container with a random parent path; never start it or run image code.
use super::{
    inventory,
    snapshots::{self, Snapshot, Staging},
};
use crate::{
    config::Layout,
    docker::{Action, engine::Engine, hex_id, run, storage, valid_name},
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::fs::File;
use uuid::Uuid;

const RESTORED: &str = "com.armilore.volume.restore";
pub(super) const SNAPSHOT: &str = "com.armilore.volume.snapshot";

pub(in crate::docker) fn validate(req: &Action) -> Result<()> {
    ensure!(
        req.confirm == req.target && valid_name(&req.target) && hex_id(&req.revision),
        "review and confirm the exact volume or backup"
    );
    match req.action.as_str() {
        "volume.backup" => ensure!(req.value.is_empty(), "unexpected volume destination"),
        "volume.restore" => ensure!(snapshots::valid_id(&req.value), "select a volume backup"),
        "volume.verify" | "volume.discard" => ensure!(
            snapshots::valid_id(&req.target) && req.value.is_empty(),
            "invalid volume backup"
        ),
        _ => bail!("unsupported volume operation"),
    }
    Ok(())
}

pub(in crate::docker) async fn execute(
    layout: &Layout,
    req: &Action,
    publish: &(dyn Fn(String) + Sync),
) -> Result<String> {
    if req.action == "volume.backup" {
        return backup(layout, req, publish).await;
    }
    let restore = req.action == "volume.restore";
    let id = if restore { &req.value } else { &req.target };
    let record = Snapshot::confirmed(layout, id, &req.revision)?;
    if req.action == "volume.discard" {
        return record.delete(layout);
    }
    let file = record.verified_file(layout).await?;
    if !restore {
        return Ok(format!(
            "{} · {} B · SHA-256 {}",
            record.name, record.bytes, record.sha256
        ));
    }
    ensure!(
        record.name != req.target,
        "restore into a new volume with a different name"
    );
    import(&req.target, &record.id, record.volume_bytes, &file, publish).await?;
    Ok(format!("{} / {} → {}", record.name, record.id, req.target))
}

pub(super) async fn import(
    name: &str,
    snapshot_id: &str,
    bytes: u64,
    file: &File,
    publish: &(dyn Fn(String) + Sync),
) -> Result<String> {
    ensure!(valid_name(name), "invalid destination volume name");
    let engine = Engine::connect().await?;
    let image = local_image(&engine).await?;
    ensure!(
        !engine
            .volumes(false)
            .await?
            .iter()
            .any(|v| v["Name"] == name),
        "destination volume already exists"
    );
    storage::reserve(&storage::docker_root().await?, bytes)?;
    // Docker volume create is idempotent. The unique label distinguishes
    // our new volume from a concurrent external create of the same name.
    let token = Uuid::new_v4().to_string();
    let label = format!("{RESTORED}={token}");
    let snapshot = format!("{SNAPSHOT}={snapshot_id}");
    run(
        &[
            "volume", "create", "--driver", "local", "--label", &label, "--label", &snapshot, name,
        ],
        30,
        4096,
    )
    .await?;
    let new = engine.volume(name).await?;
    ensure!(
        new["Labels"][RESTORED] == token
            && new["Labels"][SNAPSHOT] == snapshot_id
            && inventory::local(&new),
        "could not confirm ownership of the new volume"
    );
    let revision = inventory::revision(&new)?;
    let transfer = Transfer {
        engine: &engine,
        name,
        revision: &revision,
        export: false,
    };
    if let Err(error) = transfer.copy(image, file, publish).await {
        // An external process may have attached since creation. Never
        // implicitly remove a volume if the transfer could not be verified.
        bail!("restore into {name} not verified; inspect this new volume before use: {error:#}");
    }
    ensure!(
        volume_bytes(&engine, name).await? == bytes,
        "restored volume {name} size differs from backup; inspect it before use"
    );
    transfer.check(None).await?;
    Ok(revision)
}

async fn volume_bytes(engine: &Engine, name: &str) -> Result<u64> {
    engine
        .volumes(true)
        .await?
        .iter()
        .find(|v| v["Name"] == name)
        .and_then(|v| v["UsageData"]["Size"].as_u64())
        .context("Docker cannot determine volume size")
}

async fn backup(
    layout: &Layout,
    req: &Action,
    publish: &(dyn Fn(String) + Sync),
) -> Result<String> {
    let (stage, file, size) = export(
        &req.target,
        &req.revision,
        |size| Staging::create(layout, size),
        publish,
    )
    .await?;
    let name = req.target.clone();
    tokio::task::spawn_blocking(move || stage.finish(name, file, size)).await?
}

pub(super) async fn export<T>(
    name: &str,
    revision: &str,
    create: impl FnOnce(u64) -> Result<(T, File)>,
    publish: &(dyn Fn(String) + Sync),
) -> Result<(T, File, u64)> {
    let engine = Engine::connect().await?;
    let transfer = Transfer {
        engine: &engine,
        name,
        revision,
        export: true,
    };
    transfer.check(None).await?;
    let image = local_image(&engine).await?;
    let size = volume_bytes(&engine, name).await?;
    let (stage, file) = create(size)?;
    transfer.copy(image, &file, publish).await?;
    ensure!(
        file.metadata()?.len() >= size,
        "archive is smaller than source volume"
    );
    ensure!(
        volume_bytes(&engine, name).await? == size,
        "volume size changed during backup"
    );
    transfer.check(None).await?;
    Ok((stage, file, size))
}

// Resolve by immutable ID, without a pull. Override any image-declared volumes
// as tmpfs so a helper never leaves anonymous volumes behind.
async fn local_image(engine: &Engine) -> Result<Value> {
    let ids = run(
        &[
            "image",
            "ls",
            "--no-trunc",
            "--quiet",
            "--filter",
            "dangling=false",
        ],
        15,
        4 * 1024 * 1024,
    )
    .await?;
    let id = ids
        .lines()
        .find(|s| s.strip_prefix("sha256:").is_some_and(hex_id))
        .context("a local Docker image is required to access volume data")?;
    let image = engine
        .image_details(id)
        .await?
        .context("local image changed")?;
    ensure!(image["Id"] == id, "unexpected local image identity");
    Ok(image)
}

struct Transfer<'a> {
    engine: &'a Engine,
    name: &'a str,
    revision: &'a str,
    export: bool,
}

impl Transfer<'_> {
    async fn check(&self, helper: Option<&str>) -> Result<()> {
        let volume = self.engine.volume(self.name).await?;
        ensure!(
            inventory::local(&volume) && inventory::revision(&volume)? == self.revision,
            "only unchanged local data volumes without driver options are supported"
        );
        let mut refs = inventory::users(self.engine)
            .await?
            .remove(self.name)
            .unwrap_or_default();
        if let Some(helper) = helper {
            let item = refs.remove(helper).context("temporary mount not found")?;
            ensure!(item["state"] == "created", "temporary container changed");
        }
        ensure!(
            self.export || refs.is_empty(),
            "the restore destination is now referenced"
        );
        let refs: Vec<_> = refs.into_values().collect();
        let active = inventory::active(&refs);
        ensure!(
            active.is_empty(),
            "stop the following containers first: {}",
            active.join(", ")
        );
        Ok(())
    }

    async fn copy(
        &self,
        image: Value,
        file: &File,
        publish: &(dyn Fn(String) + Sync),
    ) -> Result<()> {
        self.check(None).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let dir = format!("/armilore-{tag}");
        let mount = format!("{dir}/data");
        let mut tmpfs = serde_json::Map::new();
        if let Some(paths) = image["Config"]["Volumes"].as_object() {
            for path in paths.keys() {
                ensure!(
                    path.starts_with('/') && path != "/" && !dir.starts_with(path),
                    "incompatible image volume"
                );
                tmpfs.insert(path.clone(), json!("size=1m"));
            }
        }
        let config = json!({
            "Image":image["Id"], "Entrypoint":["/armilore-no-entrypoint"],"Cmd":[],
            "Labels":{"com.armilore.volume.transfer":tag},
            "NetworkDisabled":true,
            "HostConfig":{"NetworkMode":"none","Tmpfs":tmpfs, "CapDrop":["ALL"],
                "Mounts":[{"Type":"volume","Source":self.name,"Target":mount,"ReadOnly":self.export,"VolumeOptions":{"NoCopy":true}}]}
        });
        let id = self
            .engine
            .create(&format!("armilore-copy-{tag}"), config)
            .await?;
        let copied = async {
            self.check(Some(&id)).await?;
            let item = self.engine.inspect(&id).await?;
            ensure!(
                item["Mounts"]
                    .as_array()
                    .is_some_and(|ms| ms.iter().any(|m| m["Type"] == "volume"
                        && m["Name"] == self.name
                        && m["Destination"] == mount
                        && m["RW"] == !self.export)),
                "Docker did not confirm the temporary volume mount"
            );
            // Include the directory itself to retain volume root mode and ownership.
            let path = if self.export {
                format!("{id}:{mount}")
            } else {
                format!("{id}:{dir}/")
            };
            let (from, to) = if self.export {
                (path.as_str(), "-")
            } else {
                ("-", path.as_str())
            };
            storage::stream(file, &["cp", from, to], self.export, publish).await?;
            self.check(Some(&id)).await
        }
        .await;
        if let Err(cleanup) = self.engine.remove_stopped(&id).await {
            let status = copied.err().map(|e| format!("{e:#}; ")).unwrap_or_default();
            bail!("{status}could not remove temporary container {id}: {cleanup}");
        }
        copied?;
        self.check(None).await
    }
}
