//! Line-oriented configuration parser and writer (1:1 Rust port of AcePanel's `confval`).
//! Preserves indentation, section boundaries, comments, and inline annotations across
//! Nginx (`nginx.conf`), INI (`my.cnf`, `php.ini`, `php-fpm.conf`), Redis (`redis.conf`),
//! and PostgreSQL (`postgresql.conf`).

#[derive(Debug, Clone, Copy)]
pub struct Codec {
    /// Key/value separator used when reading (`""` splits on ASCII whitespace).
    pub delim: &'static str,
    /// Separator inserted when formatting written lines.
    pub assign: &'static str,
    /// Optional trailing terminator (e.g. `";"` for Nginx).
    pub terminator: &'static str,
    /// Optional surrounding quote applied on write and stripped on read.
    pub quote: &'static str,
    /// Comment prefixes recognized; the first is used when commenting out a key.
    pub comments: &'static [&'static str],
    /// Whether `[section]` headers partition keys.
    pub sections: bool,
    /// Whether trailing inline comments outside quotes should be preserved.
    pub inline_comment: bool,
    /// Require at least one value token (to distinguish directives from block openers).
    pub require_value: bool,
    /// Indentation applied when appending a brand-new key.
    pub append_indent: &'static str,
}

impl Codec {
    pub const DIRECTIVE: Self = Self {
        delim: "",
        assign: " ",
        terminator: "",
        quote: "",
        comments: &["#"],
        sections: false,
        inline_comment: false,
        require_value: false,
        append_indent: "",
    };

    pub const NGINX: Self = Self {
        delim: "",
        assign: " ",
        terminator: ";",
        quote: "",
        comments: &["#"],
        sections: false,
        inline_comment: true,
        require_value: true,
        append_indent: "    ",
    };

    pub const POSTGRES: Self = Self {
        delim: "=",
        assign: " = ",
        terminator: "",
        quote: "'",
        comments: &["#"],
        sections: false,
        inline_comment: true,
        require_value: false,
        append_indent: "",
    };

    pub const SECTION_INI: Self = Self {
        delim: "=",
        assign: " = ",
        terminator: "",
        quote: "",
        comments: &["#", ";"],
        sections: true,
        inline_comment: false,
        require_value: false,
        append_indent: "",
    };

    pub const PHP_INI: Self = Self {
        delim: "=",
        assign: " = ",
        terminator: "",
        quote: "",
        comments: &[";", "#"],
        sections: false,
        inline_comment: false,
        require_value: false,
        append_indent: "",
    };

    pub fn get(&self, content: &str, key: &str) -> String {
        self.get_in(content, "", key)
    }

    pub fn get_in(&self, content: &str, section: &str, key: &str) -> String {
        let mut current = String::new();
        for raw in content.split('\n') {
            if let Some(name) = section_name(raw) {
                current = name.to_string();
                continue;
            }
            if self.sections && current != section {
                continue;
            }
            let parsed = self.parse(raw);
            if parsed.ok && parsed.commented.is_empty() && parsed.key == key {
                return parsed.value;
            }
        }
        String::new()
    }

    pub fn set(&self, content: &str, key: &str, value: &str) -> String {
        self.set_in(content, "", key, value)
    }

    pub fn set_in(&self, content: &str, section: &str, key: &str, value: &str) -> String {
        let clean_val = value.replace(['\n', '\r'], "");
        let mut result: Vec<String> = Vec::new();
        let mut current = String::new();
        let mut found = false;
        let mut section_end: Option<usize> = None;

        for raw in content.split('\n') {
            let raw_no_cr = raw.strip_suffix('\r').unwrap_or(raw);
            if let Some(name) = section_name(raw_no_cr) {
                current = name.to_string();
                result.push(raw_no_cr.to_string());
                continue;
            }
            if self.sections && current == section && !raw_no_cr.trim().is_empty() {
                section_end = Some(result.len());
            }
            if self.sections && current != section {
                result.push(raw_no_cr.to_string());
                continue;
            }

            let parsed = self.parse(raw_no_cr);
            if !parsed.ok || parsed.key != key {
                result.push(raw_no_cr.to_string());
                continue;
            }

            if found {
                continue;
            }
            found = true;

            if clean_val.is_empty() {
                if parsed.commented.is_empty() {
                    result.push(format!(
                        "{}{} {}",
                        parsed.indent,
                        self.comment_prefix(),
                        raw_no_cr.trim()
                    ));
                } else {
                    result.push(raw_no_cr.to_string());
                }
                continue;
            }

            let trailing = if parsed.comment.is_empty() {
                String::new()
            } else {
                format!(" {}", parsed.comment)
            };
            result.push(format!(
                "{}{}{}",
                parsed.indent,
                self.format_line(key, &clean_val),
                trailing
            ));
            if self.sections {
                section_end = Some(result.len() - 1);
            }
        }

        if found || clean_val.is_empty() {
            return result.join("\n");
        }

        let new_line = format!(
            "{}{}",
            self.append_indent,
            self.format_line(key, &clean_val)
        );
        if !self.sections {
            result.push(new_line);
        } else if let Some(idx) = section_end {
            result.insert(idx + 1, new_line);
        } else {
            result.push(String::new());
            result.push(format!("[{section}]"));
            result.push(new_line);
        }
        result.join("\n")
    }

    fn parse(&self, raw: &str) -> ParsedLine {
        let indent = indent_of(raw).to_string();
        let mut body = raw.trim();
        if body.is_empty() {
            return ParsedLine::empty(indent);
        }
        let commented = self.comment_of(body).to_string();
        if !commented.is_empty() {
            body = body[commented.len()..].trim();
        }

        let (body_no_comment, inline) = if self.inline_comment {
            self.cut_comment(body)
        } else {
            (body, "")
        };
        let mut work = body_no_comment;
        if !self.terminator.is_empty() {
            let Some(stripped) = work.strip_suffix(self.terminator) else {
                return ParsedLine::empty(indent);
            };
            work = stripped.trim();
        }

        let Some((k, v)) = self.split(work) else {
            return ParsedLine::empty(indent);
        };
        ParsedLine {
            indent,
            commented,
            key: k.to_string(),
            value: self.unquote(v).to_string(),
            comment: inline.to_string(),
            ok: true,
        }
    }

    fn split<'a>(&self, body: &'a str) -> Option<(&'a str, &'a str)> {
        if !self.delim.is_empty() {
            let (k, v) = body.split_once(self.delim)?;
            let k = k.trim();
            if k.is_empty() {
                return None;
            }
            return Some((k, v.trim()));
        }
        let mut iter = body.split_whitespace();
        let key = iter.next()?;
        let rest_start = body.find(key)? + key.len();
        let val = body[rest_start..].trim();
        if self.require_value && val.is_empty() {
            return None;
        }
        Some((key, val))
    }

    fn cut_comment<'a>(&self, body: &'a str) -> (&'a str, &'a str) {
        let mut in_single = false;
        let mut in_double = false;
        for (i, ch) in body.char_indices() {
            match ch {
                '\'' if !in_double => in_single = !in_single,
                '"' if !in_single => in_double = !in_double,
                _ if !in_single && !in_double => {
                    for prefix in self.comments {
                        if body[i..].starts_with(prefix) {
                            return (body[..i].trim_end(), &body[i..]);
                        }
                    }
                }
                _ => {}
            }
        }
        (body, "")
    }

    fn unquote<'a>(&self, value: &'a str) -> &'a str {
        if self.quote.is_empty() || value.len() < 2 {
            return value;
        }
        let bytes = value.as_bytes();
        if (bytes[0] == b'\'' || bytes[0] == b'"') && bytes[bytes.len() - 1] == bytes[0] {
            return &value[1..value.len() - 1];
        }
        value
    }

    fn format_line(&self, key: &str, value: &str) -> String {
        format!(
            "{}{}{}{}{}{}",
            key, self.assign, self.quote, value, self.quote, self.terminator
        )
    }

    fn comment_prefix(&self) -> &'static str {
        self.comments.first().copied().unwrap_or("#")
    }

    fn comment_of(&self, trimmed: &str) -> &'static str {
        for prefix in self.comments {
            if trimmed.starts_with(prefix) {
                return prefix;
            }
        }
        ""
    }
}

struct ParsedLine {
    indent: String,
    commented: String,
    key: String,
    value: String,
    comment: String,
    ok: bool,
}

impl ParsedLine {
    fn empty(indent: String) -> Self {
        Self {
            indent,
            commented: String::new(),
            key: String::new(),
            value: String::new(),
            comment: String::new(),
            ok: false,
        }
    }
}

fn section_name(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.starts_with('[') && trimmed.ends_with(']') && trimmed.len() >= 2 {
        Some(trimmed[1..trimmed.len() - 1].trim())
    } else {
        None
    }
}

fn indent_of(raw: &str) -> &str {
    let trimmed = raw.trim_start_matches([' ', '\t']);
    &raw[..raw.len() - trimmed.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nginx_roundtrip_preserves_indent_and_comments() {
        let src = "worker_processes auto;\nevents {\n    worker_connections 1024; # old\n}\nhttp {\n    # gzip off;\n    keepalive_timeout 65;\n}\n";
        assert_eq!(Codec::NGINX.get(src, "worker_processes"), "auto");
        assert_eq!(Codec::NGINX.get(src, "worker_connections"), "1024");
        assert_eq!(Codec::NGINX.get(src, "gzip"), "");

        let out = Codec::NGINX.set(src, "worker_connections", "65535");
        let out = Codec::NGINX.set(&out, "gzip", "on");
        assert!(out.contains("    worker_connections 65535; # old"));
        assert!(out.contains("    gzip on;"));
        assert_eq!(Codec::NGINX.get(&out, "gzip"), "on");
    }

    #[test]
    fn section_ini_targets_mysqld_without_touching_client() {
        let src = "[client]\nport = 3306\n\n[mysqld]\nport = 3306\nmax_connections = 151\n";
        let out = Codec::SECTION_INI.set_in(src, "mysqld", "max_connections", "500");
        let out = Codec::SECTION_INI.set_in(&out, "mysqld", "innodb_buffer_pool_size", "1G");
        assert_eq!(Codec::SECTION_INI.get_in(&out, "client", "port"), "3306");
        assert_eq!(
            Codec::SECTION_INI.get_in(&out, "mysqld", "max_connections"),
            "500"
        );
        assert_eq!(
            Codec::SECTION_INI.get_in(&out, "mysqld", "innodb_buffer_pool_size"),
            "1G"
        );
    }

    #[test]
    fn php_ini_uncomments_and_redis_directive_writes() {
        let ini = ";upload_max_filesize = 2M\nmemory_limit = 128M\n";
        let out = Codec::PHP_INI.set(ini, "upload_max_filesize", "64M");
        assert_eq!(Codec::PHP_INI.get(&out, "upload_max_filesize"), "64M");

        let redis = "# requirepass foobared\nmaxmemory 256mb\n";
        let out = Codec::DIRECTIVE.set(redis, "requirepass", "secret123");
        assert_eq!(Codec::DIRECTIVE.get(&out, "requirepass"), "secret123");
    }
}
