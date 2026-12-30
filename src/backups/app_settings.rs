//! Private deployment state paired with the archive in the panel database.
//! These fields can contain credentials. Never serialize them into a job or API response.
use super::source::Source;
use crate::{
    catalog::project_backup::{Active, Receipt},
    db::Database,
    docker::project_storage::Storage,
};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, PartialEq)]
struct Identity {
    package: String,
    deployment: String,
    installed_at: i64,
    bundle: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct AppSettings {
    identity: Identity,
    params_json: String,
    advanced_json: String,
    compose_yaml: String,
    web_ui: String,
    previous: Option<String>,
    #[serde(default, rename = "upgrade", skip_serializing_if = "Option::is_none")]
    pub(super) project: Option<Receipt>,
}

impl AppSettings {
    fn read(conn: &Connection, source: &Source, name: &str) -> Result<Self> {
        conn.query_row(
            "SELECT i.package,i.deployment,i.installed_at,
                i.bundle_digest,
                i.params_json,i.advanced_json,i.compose_yaml,i.web_ui,
                (SELECT value FROM settings WHERE key='previous_config:'||i.id)
             FROM app_installs i WHERE i.id=?1 AND i.name=?2 AND i.version=?3",
            params![source.install_id(), name, source.app_version()],
            |row| {
                Ok(Self {
                    identity: Identity {
                        package: row.get(0)?,
                        deployment: row.get(1)?,
                        installed_at: row.get(2)?,
                        bundle: row.get(3)?,
                    },
                    params_json: row.get(4)?,
                    advanced_json: row.get(5)?,
                    compose_yaml: row.get(6)?,
                    web_ui: row.get(7)?,
                    previous: row.get(8)?,
                    project: source.project.clone(),
                })
            },
        )
        .optional()?
        .context("original application no longer available")
    }

    pub(super) fn capture(db: &Database, source: &Source, name: &str) -> Result<String> {
        db.with_conn(|conn| Ok(serde_json::to_string(&Self::read(conn, source, name)?)?))
    }

    fn verify(&self, conn: &Connection, source: &Source, name: &str) -> Result<()> {
        ensure!(
            self.identity == Self::read(conn, source, name)?.identity,
            "application installation or package revision changed since backup"
        );
        Ok(())
    }

    pub(super) fn load(db: &Database, source: &Source, name: &str, raw: &str) -> Result<Self> {
        let saved: Self =
            serde_json::from_str(raw).context("invalid application backup settings")?;
        db.with_conn(|conn| saved.verify(conn, source, name))?;
        Ok(saved)
    }

    pub(super) fn use_compose(&mut self, yaml: &str) -> Result<()> {
        let mut config: crate::catalog::ContainerAdvancedConfig =
            serde_json::from_str(&self.advanced_json)?;
        config.edit_compose = true;
        self.advanced_json = serde_json::to_string(&config)?;
        self.compose_yaml = yaml.to_owned();
        Ok(())
    }

    pub(super) fn apply(
        &self,
        db: &Database,
        source: &Source,
        name: &str,
        activation: Option<(i64, &Active, Storage)>,
    ) -> Result<()> {
        db.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            self.verify(&tx, source, name)?;
            let id = source.install_id();
            let changed = tx.execute(
                "UPDATE app_installs SET params_json=?2,advanced_json=?3,compose_yaml=?4,web_ui=?5,
                     updated_at=unixepoch(),last_probed_at=0 WHERE id=?1",
                params![id,self.params_json,self.advanced_json,self.compose_yaml,self.web_ui],
            )?;
            ensure!(changed == 1, "could not restore application settings");
            let key = format!("previous_config:{id}");
            if let Some(previous) = &self.previous {
                tx.execute(
                    "INSERT INTO settings(key,value,updated_at) VALUES(?1,?2,unixepoch())
                     ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                    params![key, previous],
                )?;
            } else {
                tx.execute("DELETE FROM settings WHERE key=?1",[key])?;
            }
            if let Some((record,before,storage))=activation{
                let receipt=self.project.as_ref().context("missing project receipt")?;
                update_attachments(&tx,id,record,receipt,before,&storage)?;
            }
            tx.commit()?;
            Ok(())
        })
    }
}

// A restore into fresh volumes changes the live mount identities. Keep the
// safety copy and earlier backups of that exact deployment restorable.
// The archived map itself is immutable and continues to index the tar members.
fn update_attachments(
    tx: &rusqlite::Transaction<'_>,
    install: i64,
    record: i64,
    restored: &Receipt,
    before: &Active,
    storage: &Storage,
) -> Result<()> {
    let mut query=tx.prepare(
        "SELECT id,restore_state,json_extract(CASE WHEN json_valid(app_settings) THEN app_settings END,'$.upgrade') AS receipt
         FROM backup_records WHERE scope='app' AND install_id=?1 AND app_settings IS NOT NULL
           AND json_extract(CASE WHEN json_valid(app_settings) THEN app_settings END,'$.upgrade.image_id')=?2"
    )?;
    let mut rows = query.query(params![install, restored.image_id])?;
    let mut ids = Vec::new();
    let mut applying = false;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        let raw: String = row.get(2)?;
        let Ok(receipt) = serde_json::from_str::<Receipt>(&raw) else {
            continue;
        };
        if !receipt.follows(restored, before) {
            continue;
        }
        if id == record {
            applying = row.get::<_, String>(1)? == "applying";
        }
        ids.push(id);
    }
    drop(rows);
    ensure!(
        applying,
        "restore record changed before saving mount identities"
    );
    let value = serde_json::to_string(storage)?;
    let mut update=tx.prepare(
        "UPDATE backup_records SET app_settings=json_set(app_settings,'$.upgrade.last_activation',json(?1))
         WHERE id=?2 AND install_id=?3 AND scope='app'"
    )?;
    for id in ids {
        ensure!(
            update.execute(params![value, id, install])? == 1,
            "deployment backup changed"
        );
    }
    Ok(())
}
