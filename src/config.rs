use anyhow::Result;
use rand::Rng;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct Layout {
    pub root: PathBuf,
    pub panel_dir: PathBuf,
    pub bin_dir: PathBuf,
    pub conf_dir: PathBuf,
    pub data_dir: PathBuf,
    pub cert_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub tmp_dir: PathBuf,
    pub apps_dir: PathBuf,
    pub docker_dir: PathBuf,
    pub sites_dir: PathBuf,
    pub backup_dir: PathBuf,
}

impl Layout {
    pub fn new(root: impl AsRef<Path>) -> Self {
        let root = root.as_ref().to_path_buf();
        let panel_dir = root.join("panel");
        Self {
            bin_dir: panel_dir.join("bin"),
            conf_dir: panel_dir.join("conf"),
            data_dir: panel_dir.join("data"),
            cert_dir: panel_dir.join("cert"),
            logs_dir: panel_dir.join("logs"),
            tmp_dir: panel_dir.join("tmp"),
            apps_dir: root.join("apps"),
            docker_dir: root.join("docker"),
            sites_dir: root.join("sites"),
            backup_dir: root.join("backup"),
            panel_dir,
            root,
        }
    }

    pub fn ensure_dirs(&self) -> Result<()> {
        for dir in [
            &self.conf_dir,
            &self.data_dir,
            &self.cert_dir,
            &self.logs_dir,
            &self.tmp_dir,
            &self.apps_dir,
            &self.docker_dir,
            &self.sites_dir,
            &self.backup_dir,
        ] {
            fs::create_dir_all(dir)?;
            #[cfg(unix)] if dir==&self.data_dir || dir==&self.cert_dir || dir==&self.conf_dir || dir==&self.backup_dir || dir==&self.tmp_dir {
                use std::os::unix::fs::PermissionsExt;
                anyhow::ensure!(fs::symlink_metadata(dir)?.is_dir(),"expected private directory");
                fs::set_permissions(dir,fs::Permissions::from_mode(0o700))?;
            }
        }
        Ok(())
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("armilore.db")
    }

    pub fn config_path(&self) -> PathBuf {
        self.conf_dir.join("panel.json")
    }

    pub fn panel_cert_path(&self) -> PathBuf {
        self.cert_dir.join("panel.crt")
    }

    pub fn panel_key_path(&self) -> PathBuf {
        self.cert_dir.join("panel.key")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PanelConfig {
    pub listen: String,
    pub entrance: String,
    pub tls_enabled: bool,
    pub bind_domain_enabled: bool,
    pub bind_domain: String,
    pub locale: String,
    pub cert_mode: String,
}

impl Default for PanelConfig {
    fn default() -> Self {
        Self {
            listen: "0.0.0.0:18080".to_string(),
            entrance: random_alnum(12),
            tls_enabled: true,
            bind_domain_enabled: false,
            bind_domain: String::new(),
            locale: "zh-CN".to_string(),
            cert_mode: "self_signed".to_string(),
        }
    }
}

impl PanelConfig {
    pub fn load_or_create(path: &Path) -> Result<Self> {
        if path.exists() {
            let raw = fs::read_to_string(path)?;
            let mut cfg: PanelConfig = serde_json::from_str(&raw)?;
            cfg.entrance = sanitize_entrance(&cfg.entrance);
            return Ok(cfg);
        }
        let cfg = Self::default();
        cfg.save(path)?;
        Ok(cfg)
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let data = serde_json::to_string_pretty(self)?;
        use std::io::Write;
        let temp=path.with_file_name(format!(".panel-{}",random_alnum(16)));
        let mut opts=fs::OpenOptions::new();
        opts.create_new(true).write(true);
        #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; opts.mode(0o600); }
        let mut f=opts.open(&temp)?;
        let res=(||->Result<()>{
            f.write_all(data.as_bytes())?;
            f.sync_all()?;
            drop(f);
            fs::rename(&temp,path)?;
            Ok(())
        })();
        if res.is_err(){let _=fs::remove_file(&temp);}
        res?;
        Ok(())
    }
}

pub fn sanitize_entrance(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .trim_matches('/')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if cleaned.is_empty() {
        "armilore".to_string()
    } else {
        cleaned
    }
}

pub fn random_alnum(len: usize) -> String {
    const CHARSET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    let mut rng = rand::thread_rng();
    (0..len)
        .map(|_| CHARSET[rng.gen_range(0..CHARSET.len())] as char)
        .collect()
}

pub fn discover_catalog_dir(layout: &Layout, explicit: Option<&Path>) -> PathBuf {
    if let Some(p) = explicit {
        return p.to_path_buf();
    }
    let prod = layout.apps_dir.join("catalog");
    if prod.exists() {
        return prod;
    }
    if let Ok(cwd) = std::env::current_dir() {
        let sibling = cwd
            .parent()
            .map(|p| p.join("armilore-appstore").join("apps"));
        if let Some(s) = sibling {
            if s.exists() {
                return s;
            }
        }
    }
    prod
}
