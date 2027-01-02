//! Line-oriented configuration codecs preserve indentation, sections and comments.

use crate::catalog::types::SettingFormat;

#[derive(Debug, Clone, Copy)]
pub struct Codec {
    /// Key/value separator used when reading (`""` splits on ASCII whitespace).
    pub delim: &'static str,
    /// Separator inserted when formatting written lines.
    pub assign: &'static str,
    /// Optional surrounding quote applied on write and stripped on read.
    pub quote: &'static str,
    /// Comment prefixes recognized; the first is used when commenting out a key.
    pub comments: &'static [&'static str],
    /// Whether `[section]` headers partition keys.
    pub sections: bool,
    /// Whether trailing inline comments outside quotes should be preserved.
    pub inline_comment: bool,
}

impl Codec {
    pub fn for_lines(format: SettingFormat) -> Option<Self> {
        match format {
            SettingFormat::Directive => Some(Self::DIRECTIVE),
            SettingFormat::Terminated | SettingFormat::Yaml => None,
            SettingFormat::Ini => Some(Self::INI),
            SettingFormat::SectionIni => Some(Self::SECTION_INI),
            SettingFormat::Quoted => Some(Self::QUOTED),
        }
    }

    pub const DIRECTIVE: Self = Self {
        delim: "",
        assign: " ",
        quote: "",
        comments: &["#"],
        sections: false,
        inline_comment: false,
    };

    pub const QUOTED: Self = Self {
        delim: "=",
        assign: " = ",
        quote: "'",
        comments: &["#"],
        sections: false,
        inline_comment: true,
    };

    pub const SECTION_INI: Self = Self {
        delim: "=",
        assign: " = ",
        quote: "",
        comments: &["#", ";"],
        sections: true,
        inline_comment: true,
    };

    pub const INI: Self = Self {
        delim: "=",
        assign: " = ",
        quote: "",
        comments: &[";", "#"],
        sections: false,
        inline_comment: true,
    };

    pub fn get(&self, content: &str, key: &str) -> String {
        self.get_in(content, "", key)
    }

    pub fn get_in(&self, content: &str, section: &str, key: &str) -> String {
        self.lookup(content, section, key).unwrap_or_default()
    }

    /// A present but empty assignment still overrides the previous file.
    pub fn lookup(&self, content: &str, section: &str, key: &str) -> Option<String> {
        let mut current = "";
        let mut result = None;
        for raw in content.lines() {
            if let Some(name) = section_name(raw) {
                current = name;
                continue;
            }
            if !self.applies(current, section) {
                continue;
            }
            let parsed = self.parse(raw);
            if parsed.ok && parsed.commented.is_empty() && parsed.key == key {
                result = Some(parsed.value);
            }
        }
        result
    }

    fn applies(&self, current: &str, section: &str) -> bool {
        if self.sections {
            return current == section;
        }
        // Conditional INI sections such as [PATH=…] override global defaults.
        self.delim != "=" || !self.quote.is_empty() || !current.contains('=')
    }

    pub fn set(&self, content: &str, key: &str, value: &str) -> String {
        self.set_in(content, "", key, value)
    }

    pub fn set_in(&self, content: &str, section: &str, key: &str, value: &str) -> String {
        let value = value.trim();
        if self.get_in(content, section, key) == value {
            return content.to_owned();
        }
        let nl = if content.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let mut output: Vec<_> = content.lines().map(str::to_owned).collect();
        let mut current = "";
        let mut insert = (!self.sections).then_some(0);
        let mut active = None;
        let mut example = None;
        for (i, line) in content.lines().enumerate() {
            if let Some(name) = section_name(line) {
                current = name;
                if self.applies(current, section) {
                    insert = Some(i + 1);
                }
                continue;
            }
            if !self.applies(current, section) {
                continue;
            }
            if !line.trim().is_empty() {
                insert = Some(i + 1);
            }
            let parsed = self.parse(line);
            if !parsed.ok || parsed.key != key {
                continue;
            }
            if !parsed.commented.is_empty() {
                example = Some((i, parsed));
            } else if value.is_empty() {
                output[i] = format!(
                    "{}{} {}",
                    parsed.indent,
                    self.comment_prefix(),
                    line.trim_start()
                );
            } else {
                active = Some((i, parsed));
            }
        }
        if !value.is_empty() {
            let setting = self.format_line(key, value);
            if let Some((i, parsed)) = active.or(example) {
                let trailing = if parsed.comment.is_empty() {
                    String::new()
                } else {
                    format!(" {}", parsed.comment)
                };
                output[i] = format!("{}{setting}{trailing}", parsed.indent);
            } else if let Some(i) = insert {
                output.insert(i, setting);
            } else {
                if !output.is_empty() {
                    output.push(String::new());
                }
                output.push(format!("[{section}]"));
                output.push(setting);
            }
        }
        let mut text = output.join(nl);
        if content.ends_with('\n') {
            text.push_str(nl);
        }
        text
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
        let Some((k, v)) = self.split(body_no_comment) else {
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
        Some((key, val))
    }

    fn cut_comment<'a>(&self, body: &'a str) -> (&'a str, &'a str) {
        let mut in_single = false;
        let mut in_double = false;
        let mut escaped = false;
        for (i, ch) in body.char_indices() {
            if escaped {
                escaped = false;
                continue;
            }
            if ch == '\\' {
                escaped = true;
                continue;
            }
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
            "{}{}{}{}{}",
            key, self.assign, self.quote, value, self.quote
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
        use super::super::directives::Document;
        let doc = Document::parse(src).unwrap();
        assert_eq!(doc.read("main", "worker_processes").unwrap(), "auto");
        assert_eq!(doc.read("events", "worker_connections").unwrap(), "1024");
        assert_eq!(doc.read("http", "gzip").unwrap(), "");
        let out = doc.write("events", "worker_connections", "65535").unwrap();
        let out = Document::parse(&out)
            .unwrap()
            .write("http", "gzip", "on")
            .unwrap();
        assert!(out.contains("    worker_connections 65535; # old"));
        assert!(out.contains("    gzip on;"));
        assert_eq!(
            Document::parse(&out).unwrap().read("http", "gzip").unwrap(),
            "on"
        );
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
        let out = Codec::INI.set(ini, "upload_max_filesize", "64M");
        assert_eq!(Codec::INI.get(&out, "upload_max_filesize"), "64M");

        let redis = "# requirepass foobared\nmaxmemory 256mb\n";
        let out = Codec::DIRECTIVE.set(redis, "requirepass", "secret123");
        assert_eq!(Codec::DIRECTIVE.get(&out, "requirepass"), "secret123");
    }
}
