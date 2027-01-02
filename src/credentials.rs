//! Authenticated storage for sensitive panel configuration. The original agent
//! namespace, key filename and associated data stay stable across upgrades.
use anyhow::{Context, Result, ensure};
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use ring::rand::{SecureRandom, SystemRandom};
use std::fs;

pub(crate) const PREFIX: &str = "sealed1:";

pub(crate) enum Store {
    Agent,
    Schedule,
    Download,
    Terminal,
    Dns,
    Authority,
    Registry,
}

impl Store {
    fn namespace(&self) -> &'static str {
        match self {
            Self::Agent => "agent",
            Self::Schedule => "schedule",
            Self::Download => "download",
            Self::Terminal => "terminal",
            Self::Dns => "dns",
            Self::Authority => "authority",
            Self::Registry => "registry",
        }
    }

    fn key(&self, layout: &crate::config::Layout, create: bool) -> Result<LessSafeKey> {
        let path = layout
            .cert_dir()
            .join(format!("{}-storage.key", self.namespace()));
        if create && !path.try_exists()? {
            let mut key = [0u8; 32];
            SystemRandom::new()
                .fill(&mut key)
                .map_err(|_| anyhow::anyhow!("storage key generation failed"))?;
            let mut options = fs::OpenOptions::new();
            options.create_new(true).write(true);
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            use std::io::Write;
            let mut out = options.open(&path)?;
            out.write_all(&key)?;
            out.sync_all()?;
        }
        use std::io::Read;
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
        let mut file = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)?;
        let meta = file.metadata()?;
        ensure!(
            meta.is_file() && meta.nlink() == 1 && meta.len() == 32,
            "invalid credentials key"
        );
        {
            use std::os::unix::fs::PermissionsExt;
            ensure!(
                meta.permissions().mode() & 0o077 == 0,
                "credentials key must be owner-only"
            );
        }
        let mut raw = [0; 32];
        file.read_exact(&mut raw)?;
        let key = UnboundKey::new(&AES_256_GCM, &raw)
            .map_err(|_| anyhow::anyhow!("invalid storage key"))?;
        Ok(LessSafeKey::new(key))
    }

    pub(crate) fn seal(
        &self,
        layout: &crate::config::Layout,
        id: i64,
        field: &str,
        value: &str,
    ) -> Result<String> {
        let key = self.key(layout, true)?;
        let mut nonce = [0u8; 12];
        SystemRandom::new()
            .fill(&mut nonce)
            .map_err(|_| anyhow::anyhow!("cannot generate nonce"))?;
        let mut data = value.as_bytes().to_vec();
        key.seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(format!("{}:{id}:{field}", self.namespace()).as_bytes()),
            &mut data,
        )
        .map_err(|_| anyhow::anyhow!("cannot protect credentials"))?;
        Ok(format!(
            "{PREFIX}{}{}",
            hex::encode(nonce),
            hex::encode(data)
        ))
    }

    pub(crate) fn open(
        &self,
        layout: &crate::config::Layout,
        id: i64,
        field: &str,
        value: &str,
    ) -> Result<String> {
        let encoded = value
            .strip_prefix(PREFIX)
            .context("expected sealed credentials")?;
        let mut bytes = hex::decode(encoded)?;
        ensure!(bytes.len() >= 28, "invalid stored credentials");
        let (nonce, body) = bytes.split_at_mut(12);
        let nonce = Nonce::try_assume_unique_for_key(nonce)
            .map_err(|_| anyhow::anyhow!("invalid credential nonce"))?;
        let plain = self
            .key(layout, false)?
            .open_in_place(
                nonce,
                Aad::from(format!("{}:{id}:{field}", self.namespace()).as_bytes()),
                body,
            )
            .map_err(|_| {
                anyhow::anyhow!("cannot unlock credentials; check the panel key or reconfigure")
            })?;
        Ok(std::str::from_utf8(plain)?.to_owned())
    }
}
