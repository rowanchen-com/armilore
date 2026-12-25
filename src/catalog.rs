//! App catalog: package manifests (`<catalog>/<id>/data.yml`) merged with the stored
//! preferences and install state.

pub mod actions;
pub mod runner;

use crate::db::Database;
use anyhow::Result;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AppPreference {
    pub package: String,
    pub home: bool,
    pub position: i64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ignored_update: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionSpec {
    pub id: String,
    #[serde(default)]
    pub destructive: bool,
    #[serde(default)]
    pub label: HashMap<String, String>,
    #[serde(default)]
    pub resource: String,
    #[serde(default)]
    pub fields: Vec<ActionField>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ActionField {
    pub key: String,
    #[serde(default)]
    pub label: HashMap<String, String>,
    #[serde(default)]
    pub hint: HashMap<String, String>,
    #[serde(rename = "type", default = "default_field_type")]
    pub kind: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choices: Option<String>,
    #[serde(default)]
    pub version_default: bool,
}

fn default_field_type() -> String {
    "text".to_string()
}

#[derive(Debug, Clone, Deserialize)]
struct RawManifest {
    id: String,
    name: String,
    #[serde(default)]
    version: String,
    #[serde(default)]
    group: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    deployment: String,
    #[serde(default)]
    homepage: String,
    #[serde(default)]
    description: HashMap<String, String>,
    #[serde(default)]
    capabilities: Vec<String>,
    #[serde(default)]
    actions: Vec<ActionSpec>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppPackage {
    pub id: String,
    pub name: String,
    pub version: String,
    pub versions: Vec<String>,
    pub group: String,
    pub kind: String,
    pub deployment: String,
    pub homepage: String,
    pub description: HashMap<String, String>,
    pub capabilities: Vec<String>,
    pub actions: Vec<ActionSpec>,
    pub installed: bool,
    pub state: String,
    pub actual: String,
    pub update: String,
    pub has_logo: bool,
    pub preference: AppPreference,
}

#[derive(Debug, Clone, Default)]
struct StoredAppState {
    installed: bool,
    actual: String,
}

#[derive(Clone)]
pub struct CatalogService {
    catalog_dir: PathBuf,
    db: Database,
}

impl CatalogService {
    pub fn new(catalog_dir: PathBuf, db: Database) -> Self {
        Self { catalog_dir, db }
    }

    pub fn catalog_dir(&self) -> &Path {
        &self.catalog_dir
    }

    pub fn logo_path(&self, id: &str) -> Option<PathBuf> {
        if !valid_app_id(id) {
            return None;
        }
        let dir = self.catalog_dir.join(id);
        for name in ["logo.svg", "logo.png", "icon.svg", "icon.png"] {
            let p = dir.join(name);
            if p.exists() {
                return Some(p);
            }
        }
        None
    }

    /// Every package with a readable manifest, sorted by saved position (unpositioned
    /// last), then by name. Unreadable or invalid manifests are skipped.
    pub fn list_packages(&self) -> Result<Vec<AppPackage>> {
        let prefs = self.load_preferences()?;
        let states = self.load_states()?;
        let mut items = Vec::new();
        if !self.catalog_dir.exists() {
            return Ok(items);
        }

        for entry in fs::read_dir(&self.catalog_dir)? {
            let entry = entry?;
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let manifest_path = path.join("data.yml");
            if !manifest_path.exists() {
                continue;
            }
            let Ok(raw_text) = fs::read_to_string(&manifest_path) else {
                continue;
            };
            let Ok(raw) = serde_yaml::from_str::<RawManifest>(&raw_text) else {
                continue;
            };
            if !valid_app_id(&raw.id) {
                continue;
            }

            let mut versions = Vec::new();
            let versions_dir = path.join("versions");
            if versions_dir.exists()
                && let Ok(v_entries) = fs::read_dir(&versions_dir)
            {
                for ve in v_entries.flatten() {
                    if ve.path().is_dir()
                        && let Some(name) = ve.file_name().to_str()
                    {
                        versions.push(name.to_string());
                    }
                }
            }
            versions.sort();
            versions.reverse();

            let pref = prefs
                .get(&raw.id)
                .cloned()
                .unwrap_or_else(|| AppPreference {
                    package: raw.id.clone(),
                    home: false,
                    position: 0,
                    ignored_update: String::new(),
                });

            let has_logo = self.logo_path(&raw.id).is_some();
            let stored = states.get(&raw.id).cloned().unwrap_or_default();

            items.push(AppPackage {
                id: raw.id,
                name: raw.name,
                version: if raw.version.is_empty() {
                    versions.first().cloned().unwrap_or_else(|| "1.0.0".into())
                } else {
                    raw.version
                },
                versions,
                group: if raw.group.is_empty() {
                    "system".into()
                } else {
                    raw.group
                },
                kind: if raw.kind.is_empty() {
                    "native".into()
                } else {
                    raw.kind
                },
                deployment: raw.deployment,
                homepage: raw.homepage,
                description: raw.description,
                capabilities: raw.capabilities,
                actions: raw.actions,
                installed: stored.installed,
                state: if stored.installed {
                    "installed".to_string()
                } else {
                    "not_installed".to_string()
                },
                actual: stored.actual.clone(),
                update: String::new(),
                has_logo,
                preference: pref,
            });
        }

        items.sort_by(|a, b| {
            let ap = a.preference.position;
            let bp = b.preference.position;
            if ap > 0 && bp > 0 && ap != bp {
                return ap.cmp(&bp);
            }
            if ap > 0 && bp == 0 {
                return std::cmp::Ordering::Less;
            }
            if ap == 0 && bp > 0 {
                return std::cmp::Ordering::Greater;
            }
            a.name.to_lowercase().cmp(&b.name.to_lowercase())
        });

        Ok(items)
    }

    fn load_states(&self) -> Result<HashMap<String, StoredAppState>> {
        self.db.with_conn(|c| {
            let mut stmt = c.prepare("SELECT package, installed, actual FROM app_states")?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    StoredAppState {
                        installed: r.get::<_, i64>(1)? != 0,
                        actual: r.get(2)?,
                    },
                ))
            })?;
            let mut map = HashMap::new();
            for row in rows.flatten() {
                map.insert(row.0, row.1);
            }
            Ok(map)
        })
    }

    pub fn set_app_installed(&self, package: &str, installed: bool, actual: &str) -> Result<()> {
        let now = chrono::Utc::now().timestamp();
        self.db.with_conn(|c| {
            c.execute(
                "INSERT INTO app_states (package, installed, actual, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(package) DO UPDATE SET
                   installed = excluded.installed,
                   actual = excluded.actual,
                   updated_at = excluded.updated_at",
                params![package, if installed { 1i64 } else { 0i64 }, actual, now],
            )?;
            Ok(())
        })
    }

    /// Read an optional `versions/<version>/data.yml` release tag (used by the
    /// prebuilt nginx/php bundles). Missing metadata is not an error.
    pub fn release_tag(&self, package: &str, version: &str) -> Option<String> {
        if !valid_app_id(package)
            || version.is_empty()
            || version.len() > 64
            || !version
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
        {
            return None;
        }
        let path = self
            .catalog_dir
            .join(package)
            .join("versions")
            .join(version)
            .join("data.yml");
        let raw = fs::read_to_string(path).ok()?;
        let value: serde_yaml::Value = serde_yaml::from_str(&raw).ok()?;
        value.get("release_tag")?.as_str().map(str::to_string)
    }

    fn load_preferences(&self) -> Result<HashMap<String, AppPreference>> {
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

fn valid_app_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}
