use super::CorsConfig;
use anyhow::{Result, ensure};
use std::fmt::Write as _;

fn origin(value: &str) -> Result<String> {
    let invalid = "expected an HTTP or HTTPS origin without a path";
    ensure!(
        !value.contains(['\\', '@', '*']) && !value.chars().any(char::is_whitespace),
        "{invalid}"
    );
    let (_, authority) = value
        .split_once("://")
        .ok_or_else(|| anyhow::anyhow!("{invalid}"))?;
    ensure!(
        !authority
            .strip_suffix('/')
            .unwrap_or(authority)
            .contains('/'),
        "{invalid}"
    );
    let parsed = url::Url::parse(value)?;
    ensure!(
        matches!(parsed.scheme(), "http" | "https")
            && parsed.host().is_some()
            && parsed.path() == "/"
            && parsed.query().is_none()
            && parsed.fragment().is_none(),
        "{invalid}"
    );
    let canonical = parsed.origin().ascii_serialization();
    ensure!(
        canonical
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b":/._-[]".contains(&b)),
        "{invalid}"
    );
    Ok(canonical)
}

fn tokens(value: &str) -> Result<String> {
    ensure!(value.len() <= 512, "CORS list is too long");
    let list: Vec<_> = value.split(',').map(str::trim).collect();
    ensure!(
        list.iter().all(|item| !item.is_empty()
            && item
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-.*".contains(&b))),
        "expected comma-separated CORS methods or header names"
    );
    Ok(list.join(","))
}

impl CorsConfig {
    pub(super) fn validate(mut self) -> Result<Self> {
        if !self.enabled {
            return Ok(Self::default());
        }
        self.allow_origins = self.allow_origins.trim().to_owned();
        if self.allow_origins == "*" {
            ensure!(
                !self.allow_credentials,
                "CORS credentials cannot be used with wildcard origin"
            );
        } else {
            ensure!(self.allow_origins.len() <= 8192, "too many CORS origins");
            let mut origins = Vec::new();
            for line in self
                .allow_origins
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let normalized = origin(line)?;
                if !origins.contains(&normalized) {
                    origins.push(normalized);
                }
            }
            ensure!(!origins.is_empty(), "CORS origin is required");
            self.allow_origins = origins.join("\n");
        }
        self.allow_methods = if self.allow_methods.trim().is_empty() {
            "GET,POST,OPTIONS,PUT,DELETE".into()
        } else {
            tokens(&self.allow_methods)?
        };
        self.allow_headers = if self.allow_headers.trim().is_empty() {
            String::new()
        } else {
            tokens(&self.allow_headers)?
        };
        if !self.expose_headers.is_empty() {
            self.expose_headers = tokens(&self.expose_headers)?;
        }
        ensure!(
            self.max_age.unwrap_or_default() <= 31_536_000,
            "CORS max age exceeds one year"
        );
        Ok(self)
    }

    pub(super) fn render_maps(&self, out: &mut String, id: i64) {
        if !self.enabled {
            return;
        }
        let mut allowed = "$http_origin".to_owned();
        if self.allow_origins != "*" {
            allowed = format!("$armilore_origin_s{id}");
            writeln!(out, "map $http_origin {allowed} {{\n    default \"\";").unwrap();
            for line in self.allow_origins.lines() {
                writeln!(out, "    \"{line}\" $http_origin;").unwrap();
            }
            writeln!(out, "}}").unwrap();
        }
        if self.preflight {
            // Only short-circuit an actual preflight, never ordinary OPTIONS.
            writeln!(out, "map \"$request_method|$http_access_control_request_method|{allowed}\" $armilore_preflight_s{id} {{").unwrap();
            writeln!(out, "    default 0;\n    \"~^OPTIONS[|][^|]+[|].+\" 1;\n}}").unwrap();
        }
    }

    pub(super) fn render_headers(&self, out: &mut String, id: i64, kind: &str) {
        if !self.enabled {
            return;
        }
        for name in [
            "Allow-Origin",
            "Allow-Methods",
            "Allow-Headers",
            "Expose-Headers",
            "Allow-Credentials",
            "Max-Age",
        ] {
            if name == "Expose-Headers" && self.expose_headers.is_empty() {
                continue;
            }
            writeln!(out, "    proxy_hide_header Access-Control-{name};").unwrap();
            if kind == "php" {
                writeln!(out, "    fastcgi_hide_header Access-Control-{name};").unwrap();
            }
        }
        let allowed = if self.allow_origins == "*" {
            "*".to_owned()
        } else {
            writeln!(out, "    add_header Vary Origin always;").unwrap();
            format!("$armilore_origin_s{id}")
        };
        writeln!(
            out,
            "    add_header Access-Control-Allow-Origin \"{allowed}\" always;"
        )
        .unwrap();
        writeln!(
            out,
            "    add_header Access-Control-Allow-Methods \"{}\" always;",
            self.allow_methods
        )
        .unwrap();
        if !self.allow_headers.is_empty() {
            writeln!(
                out,
                "    add_header Access-Control-Allow-Headers \"{}\" always;",
                self.allow_headers
            )
            .unwrap();
        }
        if !self.expose_headers.is_empty() {
            writeln!(
                out,
                "    add_header Access-Control-Expose-Headers \"{}\" always;",
                self.expose_headers
            )
            .unwrap();
        }
        if self.allow_credentials {
            writeln!(
                out,
                "    add_header Access-Control-Allow-Credentials \"true\" always;"
            )
            .unwrap();
        }
        if self.preflight {
            writeln!(
                out,
                "    add_header Access-Control-Max-Age {} always;",
                self.max_age.unwrap_or(1728000)
            )
            .unwrap();
            writeln!(out, "    if ($armilore_preflight_s{id}) {{ return 204; }}").unwrap();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_list_is_normalized_and_cannot_supply_nginx_directives() {
        for invalid in [
            "*",
            "null",
            "https://example.com/path",
            "https://example.com;",
            "https://$host",
            "https://user@example.com",
            "https://*.example.com",
            "https://a.com,https://b.com",
        ] {
            assert!(origin(invalid).is_err(), "{invalid}");
        }
        let config = CorsConfig {
            enabled: true,
            allow_origins: "https://A.com:443/\r\nhttps://a.com\nhttp://[::1]:8080".into(),
            ..Default::default()
        }
        .validate()
        .unwrap();
        assert_eq!(config.allow_origins, "https://a.com\nhttp://[::1]:8080");
        assert!(tokens("GET,POST;").is_err());
    }
}
