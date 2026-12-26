//! PHP extension inventory and verification helpers for managed and system PHP-FPM runtimes.

use super::paths::validate_version;
use anyhow::{Result, ensure};
use serde::Serialize;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct PhpExtensionItem {
    pub slug: String,
    pub name: String,
    pub package: String,
    pub description: String,
    pub installed: bool,
    pub core: bool,
    pub manageable: bool,
}

/// Inspects installed PHP versions and loaded extensions for the native workbench profile.
pub(super) async fn collect_php_runtime(
    root: &Path,
    primary_conf: &Path,
    version: &str,
) -> Result<(Vec<PhpExtensionItem>, Vec<String>)> {
    if primary_conf.starts_with("/etc/php") {
        let deb_bin = format!("/usr/sbin/php-fpm{version}");
        let bin = if Path::new(&deb_bin).is_file() {
            deb_bin
        } else {
            "/usr/sbin/php-fpm".to_owned()
        };
        let mut command = tokio::process::Command::new(bin);
        return Ok((
            read_php_modules(&mut command).await?,
            vec![version.to_owned()],
        ));
    }

    let base = root.join("server/php");
    let mut versions = Vec::new();
    if let Ok(entries) = fs::read_dir(&base) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if validate_version("php", &name).is_ok() && entry.path().join("bin/php").is_file() {
                versions.push(name);
            }
        }
    }
    versions.sort();
    let modules = if versions.iter().any(|v| v == version) {
        load_php_extensions(&base.join(version)).await?
    } else {
        Vec::new()
    };
    Ok((modules, versions))
}

/// A package may return exit code zero after skipping a protected or absent module.
pub(crate) async fn verify_php_modules(
    root: &Path,
    version: &str,
    extensions: &str,
    install: bool,
) -> Result<()> {
    validate_version("php", version)?;
    ensure!(!version.is_empty(), "missing PHP version");
    let modules = load_php_extensions(&root.join("server/php").join(version)).await?;
    for spec in extensions.split(',') {
        let identifier = spec.split(':').next().unwrap_or_default();
        let item = modules.iter().find(|m| {
            if install {
                m.package == identifier
            } else {
                m.slug == identifier
            }
        });
        if let Some(item) = item {
            ensure!(
                item.installed == install,
                "PHP {version} module {} did not reach the requested state",
                item.slug
            );
        }
    }
    Ok(())
}

async fn load_php_extensions(dir: &Path) -> Result<Vec<PhpExtensionItem>> {
    let mut command = tokio::process::Command::new(dir.join("bin/php"));
    command
        .env("PHP_INI_SCAN_DIR", dir.join("etc/conf.d"))
        .arg("-c")
        .arg(dir.join("etc/php.ini"));
    let mut modules = read_php_modules(&mut command).await?;
    for item in &mut modules {
        if item.installed && item.manageable {
            let ini = dir
                .join("etc/conf.d")
                .join(format!("50-pie-{}.ini", item.slug));
            item.manageable = ini.symlink_metadata().is_ok_and(|meta| meta.is_file());
        }
    }
    Ok(modules)
}

async fn read_php_modules(command: &mut tokio::process::Command) -> Result<Vec<PhpExtensionItem>> {
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        command.arg("-m").kill_on_drop(true).output(),
    )
    .await??;
    ensure!(result.status.success(), "could not read PHP modules");
    let builtin = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        tokio::process::Command::new(command.as_std().get_program())
            .args(["-n", "-m"])
            .kill_on_drop(true)
            .output(),
    )
    .await;
    let parse = |stdout: &[u8]| {
        let mut modules = std::collections::BTreeMap::new();
        let mut in_list = false;
        for line in String::from_utf8_lossy(stdout).lines().map(str::trim) {
            if line.starts_with('[') {
                in_list = matches!(line, "[PHP Modules]" | "[Zend Modules]");
                continue;
            }
            if !in_list || line.is_empty() || line.len() > 96 || line.contains(':') {
                continue;
            }
            let slug = line
                .strip_prefix("Zend ")
                .unwrap_or(line)
                .to_ascii_lowercase();
            modules.insert(slug, line.to_owned());
        }
        modules
    };
    let loaded = parse(&result.stdout);
    ensure!(!loaded.is_empty(), "no PHP module list returned");
    let builtins = match builtin {
        Ok(Ok(output)) if output.status.success() => parse(&output.stdout),
        _ => Default::default(),
    };
    let mut catalog = default_php_extension_catalog();
    for item in &mut catalog {
        item.installed = loaded.contains_key(&item.slug);
        item.core = builtins.contains_key(&item.slug);
        // If PHP could not report its built-ins, retain the loaded list as read-only.
        item.manageable = !item.core
            && !item.package.starts_with("builtin/")
            && (!item.installed || !builtins.is_empty());
    }
    catalog.retain(|item| item.installed || !item.package.starts_with("builtin/"));
    for (slug, name) in loaded {
        if catalog.iter().any(|item| item.slug == slug) {
            continue;
        }
        catalog.push(PhpExtensionItem {
            core: builtins.contains_key(&slug),
            manageable: false,
            slug,
            name,
            package: String::new(),
            description: String::new(),
            installed: true,
        });
    }
    catalog.sort_by(|a, b| {
        b.installed
            .cmp(&a.installed)
            .then_with(|| a.slug.cmp(&b.slug))
    });
    Ok(catalog)
}

fn default_php_extension_catalog() -> Vec<PhpExtensionItem> {
    let mk = |slug: &str, name: &str, package: &str, desc: &str, core: bool| PhpExtensionItem {
        slug: slug.into(),
        name: name.into(),
        package: package.into(),
        description: desc.into(),
        installed: core,
        core,
        manageable: false,
    };
    vec![
        mk(
            "opcache",
            "OPcache",
            "builtin/opcache",
            "字节码缓存与 JIT 加速引擎",
            true,
        ),
        mk(
            "pdo_mysql",
            "PDO MySQL",
            "builtin/pdo_mysql",
            "MySQL / MariaDB PDO 数据库驱动",
            true,
        ),
        mk(
            "pdo_pgsql",
            "PDO PostgreSQL",
            "builtin/pdo_pgsql",
            "PostgreSQL PDO 数据库驱动",
            true,
        ),
        mk(
            "gd",
            "GD",
            "builtin/gd",
            "WebP / JPEG / PNG 图像处理库",
            true,
        ),
        mk(
            "intl",
            "Intl",
            "builtin/intl",
            "Unicode 国际化与本地化支持",
            true,
        ),
        mk(
            "mbstring",
            "Mbstring",
            "builtin/mbstring",
            "多字节字符串处理",
            true,
        ),
        mk(
            "sodium",
            "Sodium",
            "builtin/sodium",
            "现代加密与密码哈希扩展",
            true,
        ),
        mk(
            "redis",
            "phpredis",
            "phpredis/phpredis",
            "高性能 Redis 客户端扩展（通过 PIE 管理）",
            false,
        ),
        mk(
            "apcu",
            "APCu",
            "apcu/apcu",
            "进程内用户数据缓存（通过 PIE 管理）",
            false,
        ),
        mk(
            "imagick",
            "Imagick",
            "imagick/imagick",
            "ImageMagick 高级图像与 PDF 处理",
            false,
        ),
        mk(
            "swoole",
            "Swoole",
            "swoole/swoole",
            "协程异步网络与高性能服务器引擎",
            false,
        ),
        mk(
            "igbinary",
            "igbinary",
            "igbinary/igbinary",
            "紧凑二进制序列化（配合 Redis/APCu）",
            false,
        ),
        mk(
            "memcached",
            "Memcached",
            "php-memcached-dev/php-memcached",
            "Memcached 分布式缓存客户端",
            false,
        ),
        mk(
            "mongodb",
            "MongoDB",
            "mongodb/mongodb-extension",
            "MongoDB 官方 PHP 驱动",
            false,
        ),
        mk(
            "xdebug",
            "Xdebug",
            "xdebug/xdebug",
            "断点调试与性能剖析工具（建议开发环境）",
            false,
        ),
        mk(
            "yaml",
            "YAML",
            "php/yaml",
            "LibYAML 配置文件解析与序列化",
            false,
        ),
    ]
}
