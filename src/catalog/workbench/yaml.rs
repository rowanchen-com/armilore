//! Only scalar leaves of declared dotted paths may be edited. Never parse a
//! submitted value as YAML (tags, aliases and nested objects are not settings).
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

pub(super) fn read(root: &Value, path: &str) -> Option<String> {
    let leaf = path.split('.').try_fold(root, |v, key| v.get(key))?;
    match leaf {
        Value::String(s) => Some(s.clone()),
        Value::Number(_) | Value::Bool(_) => Some(leaf.to_string()),
        _ => None,
    }
}

fn update(root: &mut Value, path: &str, value: &str) -> Result<()> {
    let map = root.as_object_mut().context("expected a YAML mapping")?;
    if let Some((head, tail)) = path.split_once('.') {
        if value.is_empty() && !map.contains_key(head) {
            return Ok(());
        }
        let child = map.entry(head).or_insert_with(|| json!({}));
        update(child, tail, value)?;
        if child.as_object().is_some_and(|obj| obj.is_empty()) {
            map.remove(head);
        }
    } else {
        ensure!(
            !map.get(path).is_some_and(|v| v.is_array() || v.is_object()),
            "expected a scalar setting"
        );
        if value.is_empty() {
            map.remove(path);
        } else {
            let item = match serde_json::from_str::<Value>(value) {
                Ok(v @ (Value::Number(_) | Value::Bool(_))) => v,
                _ => Value::String(value.to_owned()),
            };
            map.insert(path.to_owned(), item);
        }
    }
    Ok(())
}

pub(super) fn write(source: &str, path: &str, value: &str) -> Result<String> {
    let mut doc: Value = yaml_serde::from_str(source)?;
    if read(&doc, path).unwrap_or_default() == value {
        return Ok(source.to_owned());
    }
    update(&mut doc, path, value)?;
    Ok(yaml_serde::to_string(&doc)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_leaves_are_independent_and_empty_branches_are_removed() {
        let doc = "storage:\n  dbPath: /data/db\n";
        let path = "storage.engine.cache";
        let result = write(doc, path, "0.5").unwrap();
        let data: Value = yaml_serde::from_str(&result).unwrap();
        assert_eq!(data["storage"]["engine"]["cache"], 0.5);
        let result = write(&result, "profiling.mode", "off").unwrap();
        let result = write(&result, path, "").unwrap();
        let data: Value = yaml_serde::from_str(&result).unwrap();
        assert_eq!(
            data,
            json!({"storage":{"dbPath":"/data/db"},"profiling":{"mode":"off"}})
        );
        assert!(write(&result, "storage.dbPath.foo", "1").is_err());
    }
}
