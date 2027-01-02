//! A target has one canonical address. Edits can rotate credentials without
//! redirecting scheduled uploads or changing where recorded copies are read.
use super::{s3, sftp, webdav};
use crate::db::Database;
use anyhow::{Context, Result, ensure};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct StorageOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) virtual_host: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) identity_file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) password_auth: Option<bool>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StorageTarget {
    #[serde(default)]
    pub id: i64,
    pub revision: i64,
    pub name: String,
    pub kind: String,
    pub endpoint: String,
    #[serde(default)]
    pub(super) bucket: String,
    #[serde(default)]
    pub(super) region: String,
    pub(super) prefix: String,
    pub(super) username: String,
    #[serde(default, skip_serializing)]
    pub(super) secret: String,
    #[serde(default)]
    pub(super) extra: StorageOptions,
}

#[derive(Serialize)]
pub struct TargetSummary {
    #[serde(flatten)]
    target: StorageTarget,
    has_secret: bool,
    schedules: u64,
    copies: u64,
}

fn row(r: &Row<'_>) -> rusqlite::Result<StorageTarget> {
    let raw: String = r.get(9)?;
    let extra = serde_json::from_str(&raw).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(9, rusqlite::types::Type::Text, Box::new(err))
    })?;
    Ok(StorageTarget {
        id: r.get(0)?,
        revision: r.get(1)?,
        name: r.get(2)?,
        kind: r.get(3)?,
        endpoint: r.get(4)?,
        bucket: r.get(5)?,
        region: r.get(6)?,
        prefix: r.get(7)?,
        username: r.get(8)?,
        extra,
        secret: String::new(),
    })
}

fn find(c: &Connection, id: i64) -> Result<Option<StorageTarget>> {
    Ok(c.query_row(
        "SELECT id,revision,name,kind,endpoint,bucket,region,prefix,username,extra_json,secret
         FROM backup_targets WHERE id=?1",
        [id],
        |r| {
            let mut target = row(r)?;
            target.secret = r.get(10)?;
            Ok(target)
        },
    )
    .optional()?)
}

pub fn load(db: &Database, id: i64) -> Result<StorageTarget> {
    db.with_conn(|c| find(c, id))?
        .context("storage target not found")
}

pub fn revision(db: &Database, id: i64) -> Result<i64> {
    db.with_conn(|c| {
        c.query_row(
            "SELECT revision FROM backup_targets WHERE id=?1",
            [id],
            |r| r.get(0),
        )
        .context("storage target not found")
    })
}

/// Local-only jobs use (0, 0). A remote selection belongs to one saved revision.
pub fn verify(c: &Connection, id: i64, revision: i64) -> Result<()> {
    if id == 0 && revision == 0 {
        return Ok(());
    }
    let valid: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM backup_targets WHERE id=?1 AND revision=?2)",
        params![id, revision],
        |r| r.get(0),
    )?;
    ensure!(valid, "backup destination changed, select it again");
    Ok(())
}

pub fn list(db: &Database) -> Result<Vec<TargetSummary>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT t.id,t.revision,t.name,t.kind,t.endpoint,t.bucket,t.region,t.prefix,t.username,t.extra_json,
                    t.secret<>'',
                    (SELECT count(*) FROM schedules WHERE storage_id=t.id)+(SELECT count(*) FROM schedule_mirrors WHERE target_id=t.id),
                    (SELECT count(*) FROM backup_records WHERE storage_id=t.id
                        AND (remote_path<>'' OR status IN ('partial','uploading')))+(SELECT count(*) FROM backup_mirrors WHERE target_id=t.id)
             FROM backup_targets t ORDER BY t.id DESC"
        )?;
        let rows = stmt.query_map([], |r| Ok(TargetSummary {
            target: row(r)?,
            has_secret: r.get(10)?,
            schedules: r.get(11)?,
            copies: r.get(12)?,
        }))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
}

fn ensure_unlinked(c: &Connection, id: i64) -> Result<()> {
    let used: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM schedules WHERE storage_id=?1
           UNION ALL SELECT 1 FROM schedule_mirrors WHERE target_id=?1
           UNION ALL SELECT 1 FROM backup_mirrors WHERE target_id=?1
           UNION ALL SELECT 1 FROM backup_records WHERE storage_id=?1
             AND (remote_path<>'' OR status IN ('partial','uploading')))",
        [id],
        |r| r.get(0),
    )?;
    ensure!(
        !used,
        "storage target is linked to schedules or remote backups"
    );
    Ok(())
}

pub fn remove(db: &Database, id: i64, revision: i64) -> Result<()> {
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        ensure_unlinked(&tx, id)?;
        let changed = tx.execute(
            "DELETE FROM backup_targets WHERE id=?1 AND revision=?2",
            params![id, revision],
        )?;
        ensure!(changed == 1, "storage target changed, refresh the list");
        tx.commit()?;
        Ok(())
    })
}

impl StorageTarget {
    fn normalize(&mut self) -> Result<()> {
        ensure!(
            self.id >= 0 && self.revision >= 0 && (self.id != 0 || self.revision == 0),
            "invalid storage target revision"
        );
        for value in [
            &mut self.name,
            &mut self.endpoint,
            &mut self.bucket,
            &mut self.region,
            &mut self.prefix,
            &mut self.username,
        ] {
            ensure!(
                !value.chars().any(char::is_control),
                "invalid control character in storage settings"
            );
            *value = value.trim().to_owned();
        }
        ensure!(
            !self.name.is_empty() && self.name.len() <= 80,
            "invalid storage name"
        );
        ensure!(!self.endpoint.is_empty(), "missing storage endpoint");
        ensure!(
            !self.prefix.split('/').any(|v| matches!(v, "." | ".."))
                && !self.prefix.contains(['?', '#', '\\']),
            "invalid remote directory"
        );
        if self.kind != "sftp" {
            self.extra.password_auth = None;
        }
        if self.kind == "ftp" {
            self.bucket.clear();
            self.region.clear();
            self.extra.identity_file = None;
            self.extra.virtual_host = None;
            self.prefix = self.prefix.trim_matches('/').to_owned();
            self.extra.port.get_or_insert(21);
            return super::ftp::validate(self);
        }
        if self.kind == "sftp" {
            self.bucket.clear();
            self.region.clear();
            self.extra.virtual_host = None;
            self.extra.identity_file = self
                .extra
                .identity_file
                .take()
                .map(|p| p.trim().to_owned())
                .filter(|p| !p.is_empty());
            if self.extra.password_auth != Some(true) {
                self.secret = self.secret.trim().to_owned();
            }
            self.prefix = sftp::remote_dir(&self.prefix)?;
            self.extra.port.get_or_insert(22);
            return sftp::validate(self);
        }

        self.endpoint = self.endpoint.trim_end_matches('/').to_owned();
        self.prefix = self.prefix.trim_matches('/').to_owned();
        self.extra.identity_file = None;
        self.extra.port = None;
        match self.kind.as_str() {
            "webdav" => {
                self.bucket.clear();
                self.region.clear();
                self.extra.virtual_host = None;
                webdav::validate(&self.endpoint, &self.username)?;
            }
            "s3" | "oss" | "cos" | "r2" | "obs" | "b2" | "kodo" | "minio" => {
                let virtual_host = matches!(self.kind.as_str(), "oss" | "cos")
                    || self.extra.virtual_host.unwrap_or(false);
                self.extra.virtual_host = Some(virtual_host);
                ensure!(!self.username.is_empty(), "S3 access key required");
                s3::build_url_and_host(&self.endpoint, &self.bucket, "", virtual_host)?;
            }
            _ => anyhow::bail!("unknown storage type"),
        }
        Ok(())
    }

    fn same_address(&self, other: &Self) -> bool {
        self.kind == other.kind
            && self.endpoint == other.endpoint
            && self.bucket == other.bucket
            && self.prefix == other.prefix
            && self.extra.port == other.extra.port
            && self.extra.virtual_host == other.extra.virtual_host
            && (!matches!(self.kind.as_str(), "sftp" | "ftp" | "webdav")
                || self.username == other.username)
    }

    pub fn save(mut self, db: &Database) -> Result<i64> {
        self.normalize()?;
        let now = Timestamp::now().as_second();
        let options = serde_json::to_string(&self.extra)?;
        db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            if self.id > 0 {
                let saved = find(&tx, self.id)?.context("storage target not found")?;
                ensure!(saved.revision == self.revision, "storage target changed, refresh the list");
                let same = self.same_address(&saved);
                if !same {
                    ensure_unlinked(&tx, self.id)?;
                }
                if self.secret.is_empty() && self.extra.identity_file.is_none() {
                    ensure!(same && self.username == saved.username, "provide credentials for the new destination");
                    ensure!(saved.extra.identity_file.is_none() && saved.extra.password_auth.unwrap_or(false)==self.extra.password_auth.unwrap_or(false), "provide new credentials");
                    self.secret = saved.secret;
                }
            }
            if !matches!(self.kind.as_str(), "sftp" | "webdav") || self.extra.password_auth==Some(true) {
                ensure!(!self.secret.trim().is_empty(), "storage credential required");
            }
            let id: i64 = tx.query_row(
                "INSERT INTO backup_targets(id,name,kind,endpoint,bucket,region,prefix,username,secret,extra_json,created_at,updated_at)
                 VALUES (NULLIF(?1,0),?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?11)
                 ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,endpoint=excluded.endpoint,
                     bucket=excluded.bucket,region=excluded.region,prefix=excluded.prefix,username=excluded.username,
                     secret=excluded.secret,extra_json=excluded.extra_json,updated_at=excluded.updated_at,revision=revision+1
                 RETURNING id",
                params![self.id,self.name,self.kind,self.endpoint,self.bucket,self.region,self.prefix,
                        self.username,self.secret,options,now], |r| r.get(0),
            )?;
            tx.commit()?;
            Ok(id)
        })
    }
}
