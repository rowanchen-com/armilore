//! Round-trip sensitive values without returning them to the editor. A marker
//! only resolves at its original path in the revision the administrator saw.
use super::config::Document;
use anyhow::{Context, Result, ensure};
use serde_json::Value;

const MASK: &str = "[armilore:masked]";

fn sensitive(key: &str, value: &str) -> bool {
    let key = key.to_ascii_lowercase();
    let text = value.to_ascii_lowercase();
    let markers = [
        "password",
        "passwd",
        "secret",
        "token",
        "credential",
        "api-key",
        "apikey",
        "api_key",
        "access-key",
        "access_key",
        "private-key",
        "private_key",
        "authorization",
        "auth-token",
        "bearer ",
        "-----begin ",
    ];
    key == "auth"
        || key.ends_with("-key")
        || markers
            .iter()
            .any(|marker| key.contains(marker) || text.contains(marker))
        || (text.contains("://") && (text.contains('@') || text.contains('?')))
        || (key.ends_with("proxy") && text.contains('@'))
}

fn visit(value: &mut Value, previous: Option<&Value>, key: &str, mask: bool) -> Result<()> {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                visit(child, previous.and_then(|v| v.get(key)), key, mask)?;
            }
        }
        Value::Array(values) => {
            for (index, child) in values.iter_mut().enumerate() {
                visit(child, previous.and_then(|v| v.get(index)), key, mask)?;
            }
        }
        Value::String(text) if mask && sensitive(key, text) => *text = MASK.into(),
        Value::String(text) if !mask && text.contains(MASK) => {
            let old = previous
                .and_then(Value::as_str)
                .context("cannot move a masked Docker setting")?;
            ensure!(
                text == MASK && sensitive(key, old),
                "replace the entire masked Docker setting or leave it unchanged"
            );
            *text = old.to_owned();
        }
        _ => {}
    }
    Ok(())
}

pub(super) fn masked(document: &Document) -> Result<Document> {
    let mut result = document.clone();
    for (key, value) in &mut result {
        visit(value, None, key, true)?;
    }
    Ok(result)
}

pub(super) fn restore(document: &mut Document, original: &Document) -> Result<()> {
    for (key, value) in document {
        visit(value, original.get(key), key, false)?;
    }
    Ok(())
}
