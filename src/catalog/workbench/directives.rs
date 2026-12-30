//! Semicolon-terminated settings live in the main context or one named block.
//! Index byte ranges once when opening a profile. Never rewrite a nested override.
use anyhow::{Context, Result, ensure};

struct Statement<'a> {
    block: &'a str,
    key: &'a str,
    start: usize,
    end: usize,
}

pub(super) struct Document<'a> {
    source: &'a str,
    statements: Vec<Statement<'a>>,
    ends: Vec<(&'a str, usize)>,
}

impl<'a> Document<'a> {
    pub fn parse(source: &'a str) -> Result<Self> {
        let mut doc = Self {
            source,
            statements: Vec::new(),
            ends: vec![("main", source.len())],
        };
        let mut block = "main";
        let mut depth = 0usize;
        let mut start: Option<usize> = None;
        let mut quote = None;
        let mut escaped = false;
        let mut comment = false;
        let mut variable = false;
        for (at, byte) in source.bytes().enumerate() {
            if comment {
                comment = byte != b'\n';
                continue;
            }
            if escaped {
                escaped = false;
                continue;
            }
            if byte == b'\\' {
                escaped = true;
                continue;
            }
            if let Some(delim) = quote {
                if byte == delim {
                    quote = None;
                }
                continue;
            }
            if variable {
                variable = byte != b'}';
                continue;
            }
            if byte == b'#' {
                comment = true;
                continue;
            }
            if byte.is_ascii_whitespace() {
                continue;
            }
            match byte {
                b'{' if at > 0 && source.as_bytes()[at - 1] == b'$' => variable = true,
                b'{' => {
                    let begin = start.take().context("unnamed configuration block")?;
                    if depth == 0 {
                        block = source[begin..at].trim();
                    }
                    depth += 1;
                }
                b'}' => {
                    ensure!(depth > 0 && start.is_none(), "invalid configuration block");
                    depth -= 1;
                    if depth == 0 {
                        doc.ends.push((block, at));
                        block = "main";
                    }
                }
                b';' => {
                    if let Some(begin) = start.take()
                        && depth <= 1
                    {
                        let text = &source[begin..at];
                        if let Some(key) = text.split_ascii_whitespace().next() {
                            doc.statements.push(Statement {
                                block,
                                key,
                                start: begin,
                                end: at,
                            });
                        }
                    }
                }
                _ => {
                    start.get_or_insert(at);
                    if matches!(byte, b'"' | b'\'') {
                        quote = Some(byte);
                    }
                }
            }
        }
        ensure!(
            depth == 0 && start.is_none() && quote.is_none() && !escaped && !variable,
            "incomplete directive, edit the raw configuration first"
        );
        Ok(doc)
    }

    fn locate(&self, section: &str, key: &str) -> Result<Option<&Statement<'a>>> {
        ensure!(!section.is_empty(), "missing configuration section");
        let mut matches = self
            .statements
            .iter()
            .filter(|s| s.key == key && s.block == section);
        let entry = matches.next();
        ensure!(
            matches.next().is_none(),
            "ambiguous directive {key}, edit the raw configuration"
        );
        Ok(entry)
    }

    pub fn read(&self, section: &str, key: &str) -> Result<&'a str> {
        let Some(item) = self.locate(section, key)? else {
            return Ok("");
        };
        Ok(self.source[item.start + key.len()..item.end].trim())
    }

    pub fn write(&self, section: &str, key: &str, value: &str) -> Result<String> {
        let value = value.trim();
        ensure!(
            !value.contains([';', '{', '}', '#', '\r', '\n', '\0']),
            "invalid directive value for {key}"
        );
        let mut output = self.source.to_owned();
        if let Some(item) = self.locate(section, key)? {
            let old = &self.source[item.start + key.len()..item.end];
            ensure!(
                !old.contains('#'),
                "edit the annotated directive {key} in the raw configuration"
            );
            if value.is_empty() {
                output.replace_range(item.start..=item.end, "");
            } else {
                let offset = old.len() - old.trim_start().len();
                let end = old.trim_end().len();
                ensure!(end > offset, "missing argument for {key}");
                output.replace_range(
                    item.start + key.len() + offset..item.start + key.len() + end,
                    value,
                );
            }
        } else if !value.is_empty() {
            ensure!(
                !section.is_empty(),
                "missing target block for {key}, sync the app store first"
            );
            let mut ends = self
                .ends
                .iter()
                .filter_map(|&(name, at)| (name == section).then_some(at));
            let end = ends
                .next()
                .with_context(|| format!("missing {section} block for {key}"))?;
            ensure!(ends.next().is_none(), "multiple {section} blocks for {key}");
            let nl = if self.source.contains("\r\n") {
                "\r\n"
            } else {
                "\n"
            };
            let line_start = self.source[..end].rfind('\n').map_or(0, |i| i + 1);
            let tail = &self.source[line_start..end];
            let inline = !tail.trim().is_empty();
            let at = if inline { end } else { line_start };
            let prefix = if inline { nl } else { "" };
            let indent = if section == "main" { "" } else { "    " };
            output.insert_str(at, &format!("{prefix}{indent}{key} {value};{nl}"));
        }
        Ok(output)
    }
}
