//! A resumable input is scoped to one account, target, database and local file.
//! The target review may expire while a large file is being uploaded.
use super::{Import, Input, Selection, Target};
use crate::{
    auth::{Principal, sha256_hex},
    state::AppState,
};
use anyhow::{Result, bail, ensure};
use serde_json::json;

impl Selection {
    pub(crate) fn upload_spec(&self, user: &Principal) -> Result<(String, String, u64)> {
        let Input::Upload { name, bytes } = &self.input else {
            bail!("select a local SQL file");
        };
        ensure!(*bytes > 0, "empty SQL file");
        let target = match &self.target {
            Target::Profile(p) => json!(["profile", p.profile, p.expected, p.expected_created_at]),
            Target::Instance(id) => json!(["instance", id]),
        };
        let key = json!([
            "sql",
            user.id,
            user.username,
            target,
            self.database,
            name,
            bytes
        ]);
        Ok((sha256_hex(serde_json::to_vec(&key)?), name.clone(), *bytes))
    }
}

impl Import {
    pub(crate) async fn review_matches(&self, state: &AppState) -> Result<bool> {
        Ok(self.selection.review(state).await?.revision == self.revision)
    }
}
