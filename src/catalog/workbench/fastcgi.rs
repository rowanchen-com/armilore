//! FastCGI workbench invariants shared by form edits, source edits and restores.
use super::codec::Codec;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

/// Only aggregate counters cross the admin API. Ignore FPM's optional worker
/// records, which can contain request URIs and script names.
#[derive(Deserialize, Serialize)]
struct Status {
    pool: String,
    #[serde(alias = "process manager")]
    process_manager: String,
    #[serde(alias = "start time")]
    start_time: u64,
    #[serde(alias = "accepted conn")]
    accepted_conn: u64,
    #[serde(alias = "listen queue")]
    listen_queue: u64,
    #[serde(alias = "max listen queue")]
    max_listen_queue: u64,
    #[serde(alias = "active processes")]
    active_processes: u64,
    #[serde(alias = "idle processes")]
    idle_processes: u64,
    #[serde(alias = "total processes")]
    total_processes: u64,
    #[serde(alias = "max active processes")]
    max_active_processes: u64,
    #[serde(alias = "max children reached")]
    max_children_reached: u64,
    #[serde(alias = "slow requests")]
    slow_requests: u64,
}

pub(super) fn status(output: &[u8]) -> Result<serde_json::Value> {
    let status: Status = serde_json::from_slice(output)?;
    ensure!(
        status.pool == "www"
            && matches!(
                status.process_manager.as_str(),
                "static" | "dynamic" | "ondemand"
            ),
        "unexpected FPM pool or process manager"
    );
    Ok(serde_json::to_value(status)?)
}

fn integer(value: &str) -> Option<i32> {
    if value.starts_with('0') && value.len() > 1 || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

fn size(value: &str) -> Option<i64> {
    let (number, factor) = match value.as_bytes().last()?.to_ascii_uppercase() {
        b'K' => (&value[..value.len() - 1], 1024),
        b'M' => (&value[..value.len() - 1], 1024 * 1024),
        b'G' => (&value[..value.len() - 1], 1024 * 1024 * 1024),
        _ => (value, 1),
    };
    i64::from(integer(number)?).checked_mul(factor)
}

fn duration(value: &str) -> Option<i32> {
    let (number, factor) = match value.as_bytes().last()? {
        b's' => (&value[..value.len() - 1], 1),
        b'm' => (&value[..value.len() - 1], 60),
        b'h' => (&value[..value.len() - 1], 3600),
        b'd' => (&value[..value.len() - 1], 86400),
        _ => (value, 1),
    };
    integer(number)?.checked_mul(factor)
}

fn functions(value: &str) -> bool {
    let mut names = HashSet::new();
    value.is_empty()
        || value.split(',').map(str::trim).all(|name| {
            name.as_bytes()
                .first()
                .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
                && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                && names.insert(name.to_ascii_lowercase())
        })
}

pub(super) fn validate_inputs(values: &BTreeMap<String, String>) -> Result<()> {
    for (field, value) in values {
        let value = value.trim();
        ensure!(
            value.len() <= 8192
                && !value.contains([';', '#'])
                && !value.chars().any(char::is_control),
            "invalid FastCGI value for {field}"
        );
        let valid = match field.as_str() {
            "short_open_tag" | "display_errors" | "expose_php" | "file_uploads"
            | "cgi_fix_pathinfo" => matches!(value, "On" | "Off" | "0" | "1"),
            "pm" => matches!(value, "static" | "dynamic" | "ondemand"),
            "date_timezone" => {
                !value.is_empty()
                    && value.len() <= 128
                    && value
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_+-/".contains(&b))
            }
            "error_reporting" => {
                !value.is_empty()
                    && value.len() <= 256
                    && value.bytes().all(|b| {
                        b.is_ascii_uppercase() || b.is_ascii_digit() || b" _~|^&()-".contains(&b)
                    })
            }
            "disable_functions" => functions(value),
            "memory_limit" => value == "-1" || size(value).is_some_and(|n| n > 0),
            "upload_max_filesize" => size(value).is_some_and(|n| n > 0),
            "post_max_size" | "opcache_jit_buffer_size" => size(value).is_some(),
            "max_input_time" | "default_socket_timeout" => {
                value == "-1" || integer(value).is_some()
            }
            "max_execution_time"
            | "pm_max_requests"
            | "tcp_max_requests"
            | "session_gc_maxlifetime"
            | "opcache_revalidate_freq" => integer(value).is_some(),
            "max_file_uploads"
            | "max_input_vars"
            | "pm_max_children"
            | "pm_start_servers"
            | "pm_min_spare_servers"
            | "pm_max_spare_servers"
            | "tcp_max_children"
            | "opcache_memory_consumption"
            | "opcache_interned_strings_buffer"
            | "opcache_max_accelerated_files" => integer(value).is_some_and(|v| v > 0),
            "pm_process_idle_timeout" | "tcp_idle_timeout" => {
                duration(value).is_some_and(|n| n > 0)
            }
            "request_terminate_timeout" | "request_slowlog_timeout" => duration(value).is_some(),
            _ => true,
        };
        ensure!(valid, "invalid FastCGI setting {field}");
    }
    Ok(())
}

fn unquoted(value: &str) -> &str {
    for quote in ['"', '\''] {
        if let Some(inner) = value
            .strip_prefix(quote)
            .and_then(|v| v.strip_suffix(quote))
        {
            return inner.trim();
        }
    }
    value
}

/// Quoted INI values are common in existing installations. Strip delimiters
/// only for the form, leaving the source and revision byte-for-byte intact.
pub(super) fn normalize_tune(values: &mut BTreeMap<String, String>) {
    for (field, value) in values {
        let raw = unquoted(value);
        let normalized = match field.as_str() {
            "disable_functions" => raw
                .split(|c: char| c == ',' || c.is_ascii_whitespace())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(","),
            "short_open_tag" | "display_errors" | "expose_php" | "file_uploads"
            | "cgi_fix_pathinfo" => {
                let numeric = field == "cgi_fix_pathinfo";
                match raw.to_ascii_lowercase().as_str() {
                    "true" | "1" | "yes" | "on" => {
                        if numeric {
                            "1"
                        } else {
                            "On"
                        }
                    }
                    "false" | "0" | "no" | "off" => {
                        if numeric {
                            "0"
                        } else {
                            "Off"
                        }
                    }
                    _ => raw,
                }
                .to_owned()
            }
            _ => raw.to_owned(),
        };
        *value = normalized;
    }
}

pub(super) fn validate_limits(ini: &str, pool: &str) -> Result<()> {
    let bytes = |key: &str, default: &str| {
        let value = Codec::INI.lookup(ini, "", key);
        size(unquoted(value.as_deref().unwrap_or(default)))
            .with_context(|| format!("invalid {key}"))
    };
    let upload = bytes("upload_max_filesize", "2M")?;
    let post = bytes("post_max_size", "8M")?;
    ensure!(
        upload > 0 && (post == 0 || post >= upload),
        "post_max_size must cover upload_max_filesize or be unlimited (0)"
    );
    let get = |key: &str| Codec::SECTION_INI.get_in(pool, "www", key);
    if unquoted(&get("pm")) == "dynamic" {
        let count = |key: &str| {
            integer(unquoted(&get(key)))
                .filter(|n| *n > 0)
                .with_context(|| format!("invalid {key}"))
        };
        let min = count("pm.min_spare_servers")?;
        let max = count("pm.max_spare_servers")?;
        ensure!(
            min <= max && max <= count("pm.max_children")?,
            "expected pm.min_spare_servers <= pm.max_spare_servers <= pm.max_children"
        );
        if !get("pm.start_servers").is_empty() {
            ensure!(
                (min..=max).contains(&count("pm.start_servers")?),
                "pm.start_servers must be within the spare server range"
            );
        }
    }
    Ok(())
}
