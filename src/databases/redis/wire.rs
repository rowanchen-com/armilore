//! One bounded RESP2 connection per operation, including AUTH and SELECT.
//! Length-prefixed arguments preserve newlines, empty fields and Unicode.
use super::super::ProfileCreds;
use anyhow::{Context, Result, bail, ensure};
use std::io::Write;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
};

const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_ITEMS: usize = 16384;
pub(super) enum Reply {
    Bytes(Vec<u8>),
    Integer(i64),
    Nil,
    Array(Vec<Reply>),
    Unsupported,
    Error(&'static str),
}

impl Reply {
    pub fn checked(self) -> Result<Self> {
        match self {
            Self::Unsupported => bail!("Redis command unavailable"),
            Self::Error(reason) => bail!("{reason}"),
            other => Ok(other),
        }
    }
    pub fn text(self) -> Result<String> {
        let Self::Bytes(bytes) = self.checked()? else {
            bail!("expected a Redis string")
        };
        String::from_utf8(bytes).context("Redis field contains binary data")
    }
    pub fn number(self) -> Result<i64> {
        let Self::Integer(n) = self.checked()? else {
            bail!("expected a Redis integer")
        };
        Ok(n)
    }
    pub fn array(self) -> Result<Vec<Reply>> {
        let Self::Array(items) = self.checked()? else {
            bail!("expected a Redis array")
        };
        Ok(items)
    }
    pub fn ok(self) -> Result<()> {
        ensure!(self.text()? == "OK", "unexpected Redis response");
        Ok(())
    }
}

// Server errors may echo arguments and secrets. Expose the category only.
fn reason(line: &str) -> &'static str {
    match line.split_ascii_whitespace().next().unwrap_or_default() {
        "NOAUTH" | "WRONGPASS" => "Redis authentication failed",
        "NOPERM" => "Redis ACL denies this operation",
        "READONLY" => "Redis server is read-only",
        "WRONGTYPE" => "Redis key type changed",
        "OOM" => "Redis memory limit reached",
        "MOVED" | "ASK" | "CROSSSLOT" => "Use a non-clustered Redis connection for key management",
        "BUSY" | "LOADING" => "Redis is busy or loading",
        _ if line.contains("DB index") => "Redis database index is unavailable",
        _ => "Redis rejected the operation",
    }
}

pub(super) struct Wire {
    stream: BufReader<TcpStream>,
    output: Vec<u8>,
    budget: usize,
    items: usize,
}

impl Wire {
    pub async fn open(p: &ProfileCreds, db: u16) -> Result<Self> {
        let c = &p.connection;
        ensure!(c.engine == "redis", "select a Redis connection");
        p.check_instance_endpoint().await?;
        let socket = TcpStream::connect((c.host.as_str(), u16::try_from(c.port)?))
            .await
            .context("cannot connect to Redis")?;
        socket.set_nodelay(true)?;
        let mut wire = Self {
            stream: BufReader::new(socket),
            output: Vec::new(),
            budget: MAX_BYTES,
            items: MAX_ITEMS,
        };
        if !p.password.is_empty() {
            let response = if c.username.is_empty() || c.username == "default" {
                wire.command(&["AUTH", &p.password]).await?
            } else {
                wire.command(&["AUTH", &c.username, &p.password]).await?
            };
            response.ok().context("Redis authentication failed")?;
        } else {
            ensure!(
                c.username.is_empty() || c.username == "default",
                "Redis ACL user requires a password"
            );
        }
        if db != 0 {
            wire.command(&["SELECT", &db.to_string()])
                .await?
                .ok()
                .context("cannot select Redis database")?;
        }
        Ok(wire)
    }

    pub fn queue(&mut self, parts: &[&str]) -> Result<()> {
        write!(self.output, "*{}\r\n", parts.len())?;
        for part in parts {
            ensure!(
                self.output.len() + part.len() + 24 <= MAX_BYTES,
                "Redis request is too large"
            );
            write!(self.output, "${}\r\n", part.len())?;
            self.output.extend_from_slice(part.as_bytes());
            self.output.extend_from_slice(b"\r\n");
        }
        Ok(())
    }

    pub async fn command(&mut self, parts: &[&str]) -> Result<Reply> {
        self.queue(parts)?;
        self.reply().await?.checked()
    }

    async fn header(&mut self) -> Result<(u8, String)> {
        let mut buf = Vec::new();
        let n = (&mut self.stream)
            .take(4096)
            .read_until(b'\n', &mut buf)
            .await?;
        self.budget = self
            .budget
            .checked_sub(n)
            .context("Redis reply exceeds the limit")?;
        ensure!(n >= 3 && buf.ends_with(b"\r\n"), "invalid Redis frame");
        Ok((buf[0], std::str::from_utf8(&buf[1..n - 2])?.to_owned()))
    }

    pub async fn reply(&mut self) -> Result<Reply> {
        if !self.output.is_empty() {
            self.stream.get_mut().write_all(&self.output).await?;
            self.output.clear();
        }
        let mut stack: Vec<(usize, Vec<Reply>)> = Vec::new();
        loop {
            self.items = self.items.checked_sub(1).context("too many Redis items")?;
            let (prefix, line) = self.header().await?;
            let mut item = match prefix {
                b'+' => Reply::Bytes(line.into_bytes()),
                b'-' if line.starts_with("ERR unknown command ") => Reply::Unsupported,
                b'-' => Reply::Error(reason(&line)),
                b':' => Reply::Integer(line.parse()?),
                b'$' | b'*' if line == "-1" => Reply::Nil,
                b'$' => {
                    let len: usize = line.parse()?;
                    self.budget = self
                        .budget
                        .checked_sub(2)
                        .and_then(|n| n.checked_sub(len))
                        .context("Redis value too large")?;
                    let mut bytes = vec![0; len + 2];
                    self.stream.read_exact(&mut bytes).await?;
                    ensure!(bytes.ends_with(b"\r\n"), "invalid Redis bulk string");
                    bytes.truncate(len);
                    Reply::Bytes(bytes)
                }
                b'*' => {
                    let count: usize = line.parse()?;
                    ensure!(
                        stack.len() < 8 && count <= self.items,
                        "oversized Redis array"
                    );
                    if count > 0 {
                        stack.push((count, Vec::new()));
                        continue;
                    }
                    Reply::Array(Vec::new())
                }
                _ => bail!("unsupported Redis reply"),
            };
            loop {
                let Some((count, items)) = stack.last_mut() else {
                    return Ok(item);
                };
                items.push(item);
                if items.len() < *count {
                    break;
                }
                item = Reply::Array(stack.pop().context("invalid Redis array")?.1);
            }
        }
    }
}
