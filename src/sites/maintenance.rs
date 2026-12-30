//! Keep the virtual host and certificate challenge live during maintenance.
//! The response must not depend on files or an upstream being online.
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::fmt::Write;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Maintenance {
    pub enabled: bool,
    message: String,
    retry_minutes: u16,
}

impl Default for Maintenance {
    fn default() -> Self {
        Self {
            enabled: false,
            message: String::new(),
            retry_minutes: 15,
        }
    }
}

impl Maintenance {
    pub(crate) fn validate(&mut self) -> Result<()> {
        self.message = self.message.trim().to_owned();
        ensure!(
            self.message.chars().count() <= 240
                && !self.message.chars().any(char::is_control)
                && (!self.enabled || !self.message.is_empty()),
            "use a one-line maintenance message of 1 to 240 characters"
        );
        ensure!(
            (1..=1440).contains(&self.retry_minutes),
            "retry interval must be 1 to 1440 minutes"
        );
        Ok(())
    }

    pub(super) fn render(&self, out: &mut String, hsts: Option<&str>) {
        // Escape both HTML text and the Nginx quoted string (including variables).
        let mut text = String::new();
        for ch in self.message.chars() {
            match ch {
                '&' | '<' | '>' | '"' | '\'' | '$' | '\\' => {
                    write!(text, "&#{};", u32::from(ch)).unwrap();
                }
                _ => text.push(ch),
            }
        }
        let page = concat!(
            "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>",
            "<title>503 Service Unavailable</title><style>",
            ":root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;",
            "font:1rem/1.6 system-ui,sans-serif}main{max-width:36em;padding:2em;overflow-wrap:anywhere}",
            "b{font:600 1rem monospace;letter-spacing:.12em}h1{font-size:1.5rem;line-height:1.5}",
            "</style><main><b>503</b><h1 dir=auto>"
        );
        writeln!(out, "    location / {{").unwrap();
        writeln!(out, "        types {{ }}").unwrap();
        writeln!(out, "        default_type text/html;").unwrap();
        writeln!(out, "        charset utf-8;").unwrap();
        // Defining local headers stops inheritance of the server's HSTS header.
        if let Some(value) = hsts {
            writeln!(
                out,
                "        add_header Strict-Transport-Security \"{value}\" always;"
            )
            .unwrap();
        }
        writeln!(out, "        add_header Cache-Control \"no-store\" always;").unwrap();
        writeln!(
            out,
            "        add_header Retry-After {} always;",
            u32::from(self.retry_minutes) * 60
        )
        .unwrap();
        writeln!(out, "        return 503 \"{page}{text}</h1></main>\";").unwrap();
        writeln!(out, "    }}").unwrap();
    }
}
