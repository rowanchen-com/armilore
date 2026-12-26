//! Application preferences, dashboard pins and installed ordering.
use super::{AppPreference, CatalogService};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::{HashMap, HashSet};

impl CatalogService {
    pub fn set_installed_instance_home(&self, install_id: i64, home: bool) -> Result<()> {
        self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            let exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_installs WHERE id=?1)",
                [install_id],
                |r| r.get(0),
            )?;
            anyhow::ensure!(exists, "installed instance not found");
            let mut ids = Self::quick_ids(&tx)?;
            if home && !ids.contains(&install_id) {
                anyhow::ensure!(
                    ids.len() < Self::MAX_DASHBOARD_QUICK_APPS,
                    "dashboard quick apps limit reached"
                );
                ids.push(install_id);
            } else if !home {
                ids.retain(|id| *id != install_id);
            }
            Self::write_quick_ids(&tx, &ids)?;
            tx.commit()?;
            Ok(())
        })
    }

    pub fn save_installed_order(&self, items: &[(i64, i64)]) -> Result<()> {
        self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            for (install_id, pos) in items {
                tx.execute(
                    "UPDATE app_installs SET sort_order = ?2 WHERE id = ?1",
                    params![install_id, pos],
                )?;
            }
            tx.commit()?;
            Ok(())
        })
    }

    /// Maximum number of installed apps that may be pinned to the Dashboard Quick Apps card.
    pub const MAX_DASHBOARD_QUICK_APPS: usize = 6;

    /// Preserve the difference between a deliberately empty list and a legacy installation.
    pub(super) fn quick_ids(c: &Connection) -> Result<Vec<i64>> {
        let saved: Option<String> = c
            .query_row(
                "SELECT value FROM settings WHERE key='dashboard_quick_apps'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        let mut ids = Vec::new();
        if let Some(raw) = saved {
            let mut exists = c.prepare("SELECT 1 FROM app_installs WHERE id=?1")?;
            for id in serde_json::from_str::<Vec<i64>>(&raw)? {
                if !ids.contains(&id) && exists.exists([id])? {
                    ids.push(id);
                }
                if ids.len() == Self::MAX_DASHBOARD_QUICK_APPS {
                    break;
                }
            }
        } else {
            let mut stmt = c.prepare(
                "SELECT id FROM app_installs WHERE home=1
                ORDER BY CASE WHEN sort_order>0 THEN 0 ELSE 1 END,sort_order,id LIMIT ?1",
            )?;
            ids = stmt
                .query_map([Self::MAX_DASHBOARD_QUICK_APPS as i64], |r| r.get(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
        }
        Ok(ids)
    }

    /// All callers hold one SQLite transaction for the order, instance and package flags.
    pub(super) fn write_quick_ids(c: &Connection, ids: &[i64]) -> Result<()> {
        anyhow::ensure!(
            ids.len() <= Self::MAX_DASHBOARD_QUICK_APPS,
            "too many quick apps"
        );
        let now = jiff::Timestamp::now().as_second();
        let mut seen = HashSet::new();
        c.execute(
            "UPDATE app_installs SET home=0,updated_at=?1 WHERE home<>0",
            [now],
        )?;
        for &id in ids {
            anyhow::ensure!(seen.insert(id), "duplicate installed instance");
            let changed = c.execute(
                "UPDATE app_installs SET home=1,updated_at=?1 WHERE id=?2",
                params![now, id],
            )?;
            anyhow::ensure!(changed == 1, "installed instance {id} no longer exists");
        }
        c.execute("UPDATE app_preferences SET home=0 WHERE home<>0", [])?;
        c.execute(
            "INSERT INTO app_preferences(package,home,position,ignored_update)
            SELECT DISTINCT package,1,0,'' FROM app_installs WHERE home=1
            ON CONFLICT(package) DO UPDATE SET home=1",
            [],
        )?;
        c.execute(
            "INSERT INTO settings(key,value,updated_at) VALUES('dashboard_quick_apps',?1,?2)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
            params![serde_json::to_string(ids)?, now],
        )?;
        Ok(())
    }

    pub fn load_dashboard_quick_app_ids(&self) -> Result<Vec<i64>> {
        self.db.with_conn(Self::quick_ids)
    }

    pub fn save_dashboard_quick_apps(&self, install_ids: &[i64]) -> Result<()> {
        self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            Self::write_quick_ids(&tx, install_ids)?;
            tx.commit()?;
            Ok(())
        })
    }

    pub(super) fn load_preferences(&self) -> Result<HashMap<String, AppPreference>> {
        self.db.with_conn(|c| {
            let mut stmt =
                c.prepare("SELECT package, home, position, ignored_update FROM app_preferences")?;
            let rows = stmt.query_map([], |r| {
                Ok(AppPreference {
                    package: r.get(0)?,
                    home: r.get::<_, i64>(1)? != 0,
                    position: r.get(2)?,
                    ignored_update: r.get(3)?,
                })
            })?;
            let mut map = HashMap::new();
            for row in rows.flatten() {
                map.insert(row.package.clone(), row);
            }
            Ok(map)
        })
    }

    pub fn save_preference(&self, pref: &AppPreference) -> Result<()> {
        self.db.with_conn(|c| {
            c.execute(
                "INSERT INTO app_preferences (package, home, position, ignored_update)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(package) DO UPDATE SET
                   home = excluded.home,
                   position = excluded.position,
                   ignored_update = excluded.ignored_update",
                params![
                    pref.package,
                    if pref.home { 1i64 } else { 0i64 },
                    pref.position,
                    pref.ignored_update
                ],
            )?;
            Ok(())
        })
    }

    pub fn save_order(&self, items: &[(String, i64)]) -> Result<()> {
        self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            for (pkg, pos) in items {
                tx.execute(
                    "INSERT INTO app_preferences (package, home, position, ignored_update)
                     VALUES (?1, 0, ?2, '')
                     ON CONFLICT(package) DO UPDATE SET position = excluded.position",
                    params![pkg, pos],
                )?;
            }
            tx.commit()?;
            Ok(())
        })
    }
}
