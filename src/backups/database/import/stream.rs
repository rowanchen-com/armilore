//! Bounded readers for external dumps. Validate the full gzip member chain
//! before a database client starts. Long INSERT and COPY rows stay streamed.
use crate::tasks;
use anyhow::{Context, Result, bail, ensure};
use flate2::read::MultiGzDecoder;
use std::{
    fs::File,
    io::{self, BufRead, BufReader, BufWriter, Read, Seek, Write},
};

#[derive(Clone, Copy)]
pub(super) enum Format {
    Sql,
    Gzip,
    Custom,
}

impl Format {
    pub fn detect(name: &str, postgres: bool) -> Result<Self> {
        let name = name.to_ascii_lowercase();
        if name.ends_with(".gz") {
            Ok(Self::Gzip)
        } else if name.ends_with(".sql") {
            Ok(Self::Sql)
        } else if postgres && (name.ends_with(".dump") || name.ends_with(".backup")) {
            Ok(Self::Custom)
        } else {
            bail!("unsupported database dump format")
        }
    }

    pub fn validate(self, source: &mut File, postgres: bool, task: i64) -> Result<()> {
        source.rewind()?;
        let mut magic = [0; 5];
        let n = source.read(&mut magic)?;
        source.rewind()?;
        if matches!(self, Self::Custom) {
            ensure!(
                n == 5 && &magic == b"PGDMP",
                "expected a PostgreSQL custom-format dump"
            );
        } else {
            ensure!(
                &magic != b"PGDMP" && !magic.starts_with(b"PK\x03\x04"),
                "select a plain SQL file or a gzip-compressed dump"
            );
            ensure!(
                matches!(self, Self::Gzip) == magic.starts_with(&[0x1f, 0x8b]),
                "gzip header and file extension disagree"
            );
            self.copy(&mut *source, postgres, io::sink(), Some(task))?;
        }
        source.rewind()?;
        Ok(())
    }

    pub fn copy(
        self,
        mut source: impl Read,
        postgres: bool,
        sink: impl Write,
        task: Option<i64>,
    ) -> Result<()> {
        let mut output = BufWriter::with_capacity(128 * 1024, sink);
        match self {
            Self::Custom => {
                io::copy(&mut source, &mut output)?;
            }
            Self::Sql => stream_sql(source, &mut output, postgres, task)?,
            Self::Gzip => stream_sql(MultiGzDecoder::new(source), &mut output, postgres, task)?,
        }
        output.flush()?;
        Ok(())
    }
}

fn stream_sql(
    input: impl Read,
    out: &mut impl Write,
    postgres: bool,
    task: Option<i64>,
) -> Result<()> {
    let mut reader = BufReader::with_capacity(128 * 1024, input);
    let mut line = Vec::with_capacity(4096);
    let mut start = true;
    let mut first = true;
    let mut payload = false;
    let mut key = None;
    let mut consumed = 0u64;
    let mut next_check = 0u64;
    if postgres {
        // Keep psql in restricted mode for the entire input, even for older
        // dumps without their own wrapper. ON_ERROR_STOP rejects old clients.
        writeln!(out, "\\restrict {}", uuid::Uuid::new_v4().simple())?;
    }
    loop {
        if consumed >= next_check {
            if task.is_some_and(|id| tasks::flags(id).1) {
                return Err(tasks::Cancelled.into());
            }
            next_check = consumed + 1024 * 1024;
        }
        line.clear();
        let n = Read::by_ref(&mut reader)
            .take(128 * 1024)
            .read_until(b'\n', &mut line)
            .context("invalid SQL stream or truncated gzip data")?;
        if n == 0 {
            break;
        }
        consumed += n as u64;
        ensure!(!line.contains(&0), "binary data in plain SQL dump");
        let bytes = if first {
            line.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&line)
        } else {
            &line
        };
        first = false;
        let complete = bytes.ends_with(b"\n");
        let at_start = start;
        start = complete;
        if at_start {
            let text = bytes.trim_ascii();
            if !text.is_empty() && !text.starts_with(b"--") && !text.starts_with(b"#") {
                if postgres
                    && !payload
                    && let Some(value) = text.strip_prefix(b"\\restrict ")
                {
                    ensure!(
                        key.is_none()
                            && !value.is_empty()
                            && value.len() <= 256
                            && value.iter().all(u8::is_ascii_alphanumeric),
                        "invalid pg_dump header"
                    );
                    key = Some(value.to_vec());
                    writeln!(out)?;
                    continue;
                }
                if postgres && let Some(value) = text.strip_prefix(b"\\unrestrict ") {
                    ensure!(key.as_deref() == Some(value), "unexpected pg_dump trailer");
                    key = None;
                    writeln!(out)?;
                    continue;
                }
                // Catch common multi-database exports before applying the first
                // statement. This is not an SQL parser or a privilege boundary.
                if !postgres {
                    let mut words = text
                        .split(|b| b.is_ascii_whitespace() || *b == 96)
                        .filter(|s| !s.is_empty());
                    let verb = words.next().unwrap_or_default();
                    let object = words.next().unwrap_or_default();
                    let database = object.eq_ignore_ascii_case(b"database")
                        || object.eq_ignore_ascii_case(b"schema");
                    if verb.eq_ignore_ascii_case(b"use")
                        || (database
                            && [b"create".as_slice(), b"drop", b"alter"]
                                .iter()
                                .any(|s| verb.eq_ignore_ascii_case(s)))
                    {
                        bail!(
                            "select a single-database dump without database switches or database DDL"
                        );
                    }
                } else if text.starts_with(b"\\connect ") || text.starts_with(b"\\c ") {
                    bail!("database switching is not supported");
                }
                payload = true;
            }
        }
        out.write_all(bytes)?;
    }
    ensure!(payload, "empty SQL dump");
    ensure!(key.is_none(), "missing pg_dump trailer");
    Ok(())
}
