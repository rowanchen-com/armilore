//! Join Engine inventory once. Docker's human-readable ps output truncates
//! mount names, and a stopped container still owns its volume references.
use crate::docker::{engine::Engine, hex_id, run, valid_name};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(super) fn revision(volume: &Value) -> Result<String> {
    let identity = [
        "Name",
        "Driver",
        "Scope",
        "Mountpoint",
        "CreatedAt",
        "Labels",
        "Options",
    ]
    .map(|key| &volume[key]);
    Ok(crate::auth::sha256_hex(serde_json::to_vec(&identity)?))
}

// A container can mount the same volume at several destinations. Count
// distinct containers but keep every mount and its access mode for inspection.
type Users = BTreeMap<String, BTreeMap<String, Value>>;

pub(super) async fn users(engine: &Engine) -> Result<Users> {
    let mut users = Users::new();
    for container in engine.containers().await? {
        let id = container["Id"]
            .as_str()
            .filter(|s| hex_id(s))
            .context("missing container ID")?;
        let name = container["Names"][0]
            .as_str()
            .unwrap_or(id)
            .trim_start_matches('/');
        for mount in container["Mounts"].as_array().into_iter().flatten() {
            if mount["Type"] != "volume" {
                continue;
            }
            let volume = mount["Name"].as_str().context("missing volume name")?;
            let user = users
                .entry(volume.to_owned())
                .or_default()
                .entry(id.to_owned())
                .or_insert_with(|| {
                    let labels = &container["Labels"];
                    json!({
                        "id":id, "name":name, "state":container["State"],
                        "service":labels["com.docker.compose.service"],
                        "project":labels["com.docker.compose.project"], "mounts":[]
                    })
                });
            user["mounts"]
                .as_array_mut()
                .context("missing mount list")?
                .push(json!({
                    "destination":mount["Destination"],"rw":mount["RW"]
                }));
        }
    }
    Ok(users)
}

fn consumers(users: &mut Users, name: &str) -> Vec<Value> {
    let mut result: Vec<_> = users
        .remove(name)
        .unwrap_or_default()
        .into_values()
        .collect();
    result.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    result
}

pub(super) fn local(volume: &Value) -> bool {
    volume["Driver"] == "local"
        && volume["Scope"] == "local"
        && (volume["Options"].is_null()
            || volume["Options"]
                .as_object()
                .is_some_and(|opts| opts.is_empty()))
}

pub(super) fn active(references: &[Value]) -> Vec<&str> {
    references
        .iter()
        .filter(|u| !matches!(u["state"].as_str(), Some("created" | "exited")))
        .filter_map(|u| u["name"].as_str())
        .collect()
}

pub(in crate::docker) async fn list() -> Result<Vec<Value>> {
    let engine = Engine::connect().await?;
    let (volumes, mut users) = tokio::try_join!(engine.volumes(false), users(&engine))?;
    let mut items = Vec::with_capacity(volumes.len());
    for volume in volumes {
        let name = volume["Name"].as_str().context("missing volume name")?;
        let references = consumers(&mut users, name);
        let names: Vec<_> = references
            .iter()
            .filter_map(|r| r["name"].as_str())
            .collect();
        items.push(
            json!({"Name":name,"Scope":volume["Scope"],"Driver":volume["Driver"],
            "Mountpoint":volume["Mountpoint"],"CreatedAt":volume["CreatedAt"],
            "Revision":revision(&volume)?,"Usage":names.len(),"References":names,
            "Archivable":local(&volume),"ActiveUsers":active(&references),
            "AppBackup":super::project::record(&volume),
            "RestoredFrom":volume["Labels"][super::transfer::SNAPSHOT].as_str().filter(|id|super::snapshots::valid_id(id)),
            "ComposeProject":volume["Labels"]["com.docker.compose.project"]}),
        );
    }
    items.sort_by(|a, b| a["Name"].as_str().cmp(&b["Name"].as_str()));
    Ok(items)
}

// Running a disk usage query can walk the entire data directory. Never call
// this from the normal inventory poll. A negative size means unknown.
pub(in crate::docker) async fn measure() -> Result<Value> {
    let engine = Engine::connect().await?;
    let volumes = engine.volumes(true).await?;
    let mut sizes = serde_json::Map::new();
    for v in volumes {
        if let (Some(name), Some(bytes)) = (v["Name"].as_str(), v["UsageData"]["Size"].as_u64()) {
            sizes.insert(
                name.to_owned(),
                json!({"bytes":bytes,"created":v["CreatedAt"],"driver":v["Driver"]}),
            );
        }
    }
    Ok(json!({"sizes":sizes}))
}

async fn inspect(name: &str) -> Result<Value> {
    ensure!(valid_name(name), "invalid volume name");
    let raw = run(&["volume", "inspect", name], 12, 1024 * 1024).await?;
    let mut items: Vec<Value> = serde_json::from_str(&raw)?;
    let item = items.pop().context("Docker volume not found")?;
    ensure!(item["Name"] == name, "unexpected volume identity");
    Ok(item)
}

pub(in crate::docker) async fn detail(name: &str) -> Result<Value> {
    let engine = Engine::connect().await.ok();
    let item = match &engine {
        Some(engine) => engine.volume(name).await?,
        None => inspect(name).await?,
    };
    let mut data = json!({"Name":name,"Driver":item["Driver"],"Scope":item["Scope"],"Labels":item["Labels"],
        "Type":item["Options"]["type"],"Mountpoint":item["Mountpoint"],"CreatedAt":item["CreatedAt"],"Revision":revision(&item)?});
    // Unknown must not be displayed as zero if this Docker context lacks a local socket.
    if let Some(engine) = engine
        && let Ok(mut refs) = users(&engine).await
    {
        data["Consumers"] = json!(consumers(&mut refs, name));
    }
    Ok(data)
}

pub(in crate::docker) async fn verify_remove(name: &str, expected: &str) -> Result<()> {
    let current = detail(name).await?;
    ensure!(
        hex_id(expected) && current["Revision"] == expected,
        "volume metadata changed; refresh and confirm again"
    );
    if let Some(refs) = current["Consumers"].as_array() {
        ensure!(refs.is_empty(), "volume is still referenced by containers");
        return Ok(());
    }
    let attached = run(
        &[
            "ps",
            "--all",
            "--filter",
            &format!("volume={name}"),
            "--format",
            "{{.Names}}",
        ],
        10,
        256 * 1024,
    )
    .await?;
    ensure!(
        attached.trim().is_empty(),
        "volume is still referenced by containers: {attached}"
    );
    Ok(())
}
