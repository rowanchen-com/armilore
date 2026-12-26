//! Declarative (`workbench:` YAML) and built-in fallback configuration tuning codecs.

use crate::catalog::{WorkbenchSpec, WorkbenchTuneField};
use crate::confval::Codec;
use anyhow::{Result, bail, ensure};
use std::collections::BTreeMap;

fn codec_get(field: &WorkbenchTuneField, content: &str) -> String {
    let directive = if field.directive.is_empty() {
        field.key.as_str()
    } else {
        field.directive.as_str()
    };
    match field.format.as_str() {
        "nginx" => Codec::NGINX.get(content, directive),
        "php_ini" | "ini" => Codec::PHP_INI.get(content, directive),
        "section_ini" => {
            let sec = if field.section.is_empty() {
                "mysqld"
            } else {
                field.section.as_str()
            };
            Codec::SECTION_INI.get_in(content, sec, directive)
        }
        "postgres" | "postgresql" => Codec::POSTGRES.get(content, directive),
        _ => Codec::DIRECTIVE.get(content, directive),
    }
}

fn codec_set(field: &WorkbenchTuneField, content: &str, value: &str) -> String {
    let directive = if field.directive.is_empty() {
        field.key.as_str()
    } else {
        field.directive.as_str()
    };
    match field.format.as_str() {
        "nginx" => Codec::NGINX.set(content, directive, value),
        "php_ini" | "ini" => Codec::PHP_INI.set(content, directive, value),
        "section_ini" => {
            let sec = if field.section.is_empty() {
                "mysqld"
            } else {
                field.section.as_str()
            };
            Codec::SECTION_INI.set_in(content, sec, directive, value)
        }
        "postgres" | "postgresql" => Codec::POSTGRES.set(content, directive, value),
        _ => Codec::DIRECTIVE.set(content, directive, value),
    }
}

pub(super) fn extract_tune(
    app_id: &str,
    primary: &str,
    secondary: &str,
    spec: Option<&WorkbenchSpec>,
) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    if let Some(wb) = spec
        && !wb.tune_fields.is_empty()
    {
        for field in &wb.tune_fields {
            let src = if field.target == "secondary" {
                secondary
            } else {
                primary
            };
            map.insert(field.key.clone(), codec_get(field, src));
        }
        return map;
    }

    match app_id {
        "nginx" => {
            for k in NGINX_TUNE_KEYS {
                map.insert((*k).to_string(), Codec::NGINX.get(primary, k));
            }
        }
        "php" => {
            for (front_key, is_fpm, real_key) in PHP_TUNE_MAPPINGS {
                let src = if *is_fpm { secondary } else { primary };
                map.insert((*front_key).to_string(), Codec::PHP_INI.get(src, real_key));
            }
        }
        "mysql" | "mariadb" => {
            for k in MYSQL_TUNE_KEYS {
                map.insert(
                    (*k).to_string(),
                    Codec::SECTION_INI.get_in(primary, "mysqld", k),
                );
            }
        }
        "postgresql" => {
            for k in POSTGRES_TUNE_KEYS {
                map.insert((*k).to_string(), Codec::POSTGRES.get(primary, k));
            }
        }
        "redis" => {
            for (front_key, real_key) in REDIS_TUNE_MAPPINGS {
                map.insert(
                    (*front_key).to_string(),
                    Codec::DIRECTIVE.get(primary, real_key),
                );
            }
        }
        _ => {}
    }
    map
}

pub(super) fn apply_tune_changes(
    app_id: &str,
    primary: &str,
    secondary: &str,
    values: &BTreeMap<String, String>,
    spec: Option<&WorkbenchSpec>,
) -> Result<(String, String)> {
    let previous = extract_tune(app_id, primary, secondary, spec);
    let changes: Vec<_> = values
        .iter()
        .filter(|(k, v)| previous.get(*k).is_some_and(|before| before != *v))
        .collect();
    ensure!(!changes.is_empty(), "no supported settings have changed");

    let mut primary_text = primary.to_string();
    let mut secondary_text = secondary.to_string();

    if let Some(wb) = spec
        && !wb.tune_fields.is_empty()
    {
        for (k, v) in changes {
            if let Some(field) = wb.tune_fields.iter().find(|f| &f.key == k) {
                if field.target == "secondary" {
                    secondary_text = codec_set(field, &secondary_text, v);
                } else {
                    primary_text = codec_set(field, &primary_text, v);
                }
            }
        }
        return Ok((primary_text, secondary_text));
    }

    match app_id {
        "nginx" => {
            for (k, v) in changes {
                if NGINX_TUNE_KEYS.contains(&k.as_str()) {
                    primary_text = Codec::NGINX.set(&primary_text, k, v);
                }
            }
        }
        "php" => {
            for (k, v) in changes {
                if let Some((is_fpm, real_key)) = map_php_key(k) {
                    if is_fpm {
                        secondary_text = Codec::PHP_INI.set(&secondary_text, real_key, v);
                    } else {
                        primary_text = Codec::PHP_INI.set(&primary_text, real_key, v);
                    }
                }
            }
        }
        "mysql" | "mariadb" => {
            for (k, v) in changes {
                if MYSQL_TUNE_KEYS.contains(&k.as_str()) {
                    primary_text = Codec::SECTION_INI.set_in(&primary_text, "mysqld", k, v);
                }
            }
        }
        "postgresql" => {
            for (k, v) in changes {
                if POSTGRES_TUNE_KEYS.contains(&k.as_str()) {
                    primary_text = Codec::POSTGRES.set(&primary_text, k, v);
                }
            }
        }
        "redis" => {
            for (k, v) in changes {
                if let Some(real_key) = map_redis_key(k) {
                    primary_text = Codec::DIRECTIVE.set(&primary_text, real_key, v);
                }
            }
        }
        _ => bail!("unsupported app"),
    }
    Ok((primary_text, secondary_text))
}

const NGINX_TUNE_KEYS: &[&str] = &[
    "worker_processes",
    "worker_connections",
    "keepalive_timeout",
    "client_max_body_size",
    "client_body_buffer_size",
    "client_header_buffer_size",
    "server_names_hash_bucket_size",
    "server_tokens",
    "gzip",
    "gzip_min_length",
    "gzip_comp_level",
    "gzip_types",
    "gzip_vary",
    "gzip_proxied",
    "brotli",
    "brotli_min_length",
    "brotli_comp_level",
    "brotli_static",
    "zstd",
    "zstd_min_length",
    "zstd_comp_level",
    "zstd_static",
];

const MYSQL_TUNE_KEYS: &[&str] = &[
    "port",
    "max_connections",
    "max_connect_errors",
    "default_storage_engine",
    "table_open_cache",
    "max_allowed_packet",
    "open_files_limit",
    "key_buffer_size",
    "sort_buffer_size",
    "read_buffer_size",
    "read_rnd_buffer_size",
    "join_buffer_size",
    "thread_cache_size",
    "thread_stack",
    "tmp_table_size",
    "max_heap_table_size",
    "myisam_sort_buffer_size",
    "innodb_buffer_pool_size",
    "innodb_log_buffer_size",
    "innodb_flush_log_at_trx_commit",
    "innodb_lock_wait_timeout",
    "innodb_max_dirty_pages_pct",
    "innodb_read_io_threads",
    "innodb_write_io_threads",
    "slow_query_log",
    "long_query_time",
];

const POSTGRES_TUNE_KEYS: &[&str] = &[
    "port",
    "max_connections",
    "shared_buffers",
    "effective_cache_size",
    "maintenance_work_mem",
    "work_mem",
    "wal_buffers",
    "min_wal_size",
    "max_wal_size",
    "checkpoint_completion_target",
    "random_page_cost",
    "effective_io_concurrency",
];

const PHP_TUNE_MAPPINGS: &[(&str, bool, &str)] = &[
    ("short_open_tag", false, "short_open_tag"),
    ("date_timezone", false, "date.timezone"),
    ("display_errors", false, "display_errors"),
    ("error_reporting", false, "error_reporting"),
    ("disable_functions", false, "disable_functions"),
    ("upload_max_filesize", false, "upload_max_filesize"),
    ("post_max_size", false, "post_max_size"),
    ("max_file_uploads", false, "max_file_uploads"),
    ("memory_limit", false, "memory_limit"),
    ("max_execution_time", false, "max_execution_time"),
    ("max_input_time", false, "max_input_time"),
    ("max_input_vars", false, "max_input_vars"),
    (
        "opcache_memory_consumption",
        false,
        "opcache.memory_consumption",
    ),
    (
        "opcache_interned_strings_buffer",
        false,
        "opcache.interned_strings_buffer",
    ),
    (
        "opcache_max_accelerated_files",
        false,
        "opcache.max_accelerated_files",
    ),
    ("opcache_revalidate_freq", false, "opcache.revalidate_freq"),
    ("opcache_jit", false, "opcache.jit"),
    ("opcache_jit_buffer_size", false, "opcache.jit_buffer_size"),
    ("session_save_handler", false, "session.save_handler"),
    ("session_save_path", false, "session.save_path"),
    ("session_gc_maxlifetime", false, "session.gc_maxlifetime"),
    ("pm", true, "pm"),
    ("pm_max_children", true, "pm.max_children"),
    ("pm_start_servers", true, "pm.start_servers"),
    ("pm_min_spare_servers", true, "pm.min_spare_servers"),
    ("pm_max_spare_servers", true, "pm.max_spare_servers"),
];

fn map_php_key(front_key: &str) -> Option<(bool, &'static str)> {
    PHP_TUNE_MAPPINGS
        .iter()
        .find(|(k, _, _)| *k == front_key)
        .map(|(_, is_fpm, real)| (*is_fpm, *real))
}

const REDIS_TUNE_MAPPINGS: &[(&str, &str)] = &[
    ("bind", "bind"),
    ("port", "port"),
    ("databases", "databases"),
    ("requirepass", "requirepass"),
    ("timeout", "timeout"),
    ("tcp_keepalive", "tcp-keepalive"),
    ("maxmemory", "maxmemory"),
    ("maxmemory_policy", "maxmemory-policy"),
    ("appendonly", "appendonly"),
    ("appendfsync", "appendfsync"),
];

fn map_redis_key(front_key: &str) -> Option<&'static str> {
    REDIS_TUNE_MAPPINGS
        .iter()
        .find(|(k, _)| *k == front_key)
        .map(|(_, real)| *real)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::CatalogService;
    use crate::catalog::supports_deep_management;
    use crate::db::Database;
    use std::fs;
    use std::path::{Path, PathBuf};

    struct TempTestDir(PathBuf);
    impl TempTestDir {
        fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "armilore-test-{prefix}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn declarative_workbench_app_works_without_rust_changes() {
        let dir = TempTestDir::new("native");
        let catalog_dir = dir.path().join("apps");
        let valkey_dir = catalog_dir.join("valkey");
        fs::create_dir_all(&valkey_dir).unwrap();
        fs::write(
            valkey_dir.join("data.yml"),
            r#"id: valkey
name: Valkey
version: "8.0"
group: database
kind: native
deployment: system
workbench:
  service_units: [valkey-server]
  process_names: [valkey-server]
  config_path: ${ARMILORE_ROOT}/server/valkey/valkey.conf
  log_path: ${ARMILORE_ROOT}/server/valkey/valkey.log
  tune_fields:
    - key: maxmemory
      directive: maxmemory
      format: directive
    - key: tcp_keepalive
      directive: tcp-keepalive
      format: directive
"#,
        )
        .unwrap();

        let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
        let catalog = CatalogService::new(catalog_dir, dir.path().to_path_buf(), db);

        assert!(!supports_deep_management("valkey"));
        assert!(catalog.supports_deep_management("valkey"));

        let spec = catalog.workbench_spec("valkey").unwrap().unwrap();
        let conf = "port 6379\nmaxmemory 256mb\ntcp-keepalive 300\n";
        let extracted = extract_tune("valkey", conf, "", Some(&spec));
        assert_eq!(
            extracted.get("maxmemory").map(String::as_str),
            Some("256mb")
        );
        assert_eq!(
            extracted.get("tcp_keepalive").map(String::as_str),
            Some("300")
        );

        let mut next = BTreeMap::new();
        next.insert("maxmemory".to_string(), "512mb".to_string());
        next.insert("tcp_keepalive".to_string(), "120".to_string());
        let (updated, _) = apply_tune_changes("valkey", conf, "", &next, Some(&spec)).unwrap();
        assert!(updated.contains("maxmemory 512mb"));
        assert!(updated.contains("tcp-keepalive 120"));
    }
}
