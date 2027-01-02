//! Encrypted submission only. Never return SMTP transcripts to logs or callers.
use super::Destination;
use crate::http_client::{HttpRequest, public_address, system_tls};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use rustls::pki_types::ServerName;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
};
use tokio_rustls::TlsConnector;

async fn exchange<S: AsyncRead + AsyncWrite + Unpin>(
    s: &mut S,
    line: &str,
    code: u16,
) -> Result<()> {
    if !line.is_empty() {
        s.write_all(line.as_bytes()).await?;
        s.write_all(b"\r\n").await?;
        s.flush().await?;
    }
    let prefix = code.to_string();
    for _ in 0..64 {
        let mut line = Vec::new();
        loop {
            ensure!(line.len() < 1024, "oversized SMTP reply");
            let b = s.read_u8().await?;
            if b == b'\n' {
                break;
            }
            line.push(b)
        }
        ensure!(line.starts_with(prefix.as_bytes()), "SMTP refused request");
        match line.get(3) {
            Some(b'-') => continue,
            Some(b' ' | b'\r') => return Ok(()),
            _ => anyhow::bail!("invalid SMTP response"),
        }
    }
    anyhow::bail!("SMTP reply limit")
}

pub(super) async fn send(dest: &Destination, body: &[u8], id: &str) -> Result<()> {
    let url = dest.endpoint()?;
    let host = url.domain().context("missing SMTP host")?;
    let port = url.port().context("missing port")?;
    let addr = public_address(host, port).await?;
    let mut tcp = TcpStream::connect((addr, port)).await?;
    if port == 587 {
        exchange(&mut tcp, "", 220).await?;
        exchange(&mut tcp, "EHLO armilore.local", 250).await?;
        exchange(&mut tcp, "STARTTLS", 220).await?;
    }
    let cfg = system_tls(&HttpRequest::new("GET", url.as_str()))?.context("missing TLS")?;
    let mut tls = TlsConnector::from(cfg)
        .connect(ServerName::try_from(host.to_owned())?, tcp)
        .await?;
    if port == 465 {
        exchange(&mut tls, "", 220).await?;
    }
    exchange(&mut tls, "EHLO armilore.local", 250).await?;
    exchange(&mut tls, "AUTH LOGIN", 334).await?;
    exchange(&mut tls, &STANDARD.encode(&dest.sender), 334).await?;
    exchange(&mut tls, &STANDARD.encode(&dest.token), 235).await?;
    exchange(&mut tls, &format!("MAIL FROM:<{}>", dest.sender), 250).await?;
    exchange(&mut tls, &format!("RCPT TO:<{}>", dest.recipient), 250).await?;
    exchange(&mut tls, "DATA", 354).await?;
    let date = jiff::Timestamp::now()
        .strftime("%a, %d %b %Y %H:%M:%S +0000")
        .to_string();
    let mut message = format!(
        "From: {}\r\nTo: {}\r\nDate: {date}\r\nMessage-ID: <{id}@armilore.local>\r\nSubject: Armilore notification\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n",
        dest.sender, dest.recipient
    );
    for line in STANDARD.encode(body).as_bytes().chunks(76) {
        message.push_str(std::str::from_utf8(line)?);
        message.push_str("\r\n");
    }
    message.push('.');
    exchange(&mut tls, &message, 250).await?;
    let _ = tls.write_all(b"QUIT\r\n").await;
    Ok(())
}
