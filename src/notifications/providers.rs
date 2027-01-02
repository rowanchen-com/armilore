use super::Destination;
use crate::http_client::{HttpRequest, HttpResponse};
use anyhow::{Result, ensure};
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Serialize, Deserialize, Default, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    #[default]
    Webhook,
    Smtp,
    Telegram,
    Wecom,
    Dingtalk,
    Feishu,
    Bark,
}

fn mailbox(addr: &str) -> bool {
    addr.len() <= 254
        && addr.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty()
                && local.len() <= 64
                && local
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
                && domain.contains('.')
                && domain.split('.').all(|s| {
                    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                })
        })
}

impl Destination {
    pub(super) fn validate_options(&self, url: &url::Url) -> Result<()> {
        use Kind::*;
        ensure!(
            self.kind == Webhook || (self.template.is_empty() && self.signing_key.is_empty()),
            "unexpected webhook options"
        );
        ensure!(
            self.kind == Smtp || self.sender.is_empty(),
            "unexpected sender"
        );
        ensure!(
            matches!(self.kind, Smtp | Telegram) || self.recipient.is_empty(),
            "unexpected recipient"
        );
        ensure!(
            matches!(self.kind, Smtp | Webhook) || self.token.is_empty(),
            "use the bot webhook URL"
        );
        match self.kind {
            Smtp => ensure!(
                matches!(url.port(), Some(465 | 587))
                    && url.path() == "/"
                    && url.query().is_none()
                    && url.domain().is_some()
                    && mailbox(&self.sender)
                    && mailbox(&self.recipient)
                    && !self.token.is_empty(),
                "use SMTP host:465 or host:587, sender, password and recipient"
            ),
            Webhook => {
                ensure!(
                    self.template.len() <= 16384 && self.signing_key.len() <= 4096,
                    "webhook options too long"
                );
                if !self.template.is_empty() {
                    ensure!(
                        serde_json::from_str::<Value>(&self.template)?.is_object(),
                        "expected a JSON object"
                    )
                }
            }
            Telegram => ensure!(
                url.host_str() == Some("api.telegram.org")
                    && url.path().starts_with("/bot")
                    && url.path().ends_with("/sendMessage")
                    && !self.recipient.is_empty()
                    && self.recipient.len() <= 128
                    && self
                        .recipient
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"@_-".contains(&b)),
                "provide a Telegram sendMessage URL and chat ID"
            ),
            _ => {}
        }
        Ok(())
    }
    pub(super) fn request(&self, event: &str, body: &[u8]) -> Result<HttpRequest> {
        let url = self.endpoint()?;
        let text = String::from_utf8_lossy(body);
        let short = format!("Armilore\n{}", text.chars().take(1800).collect::<String>());
        let data = match self.kind {
            Kind::Webhook if self.template.is_empty() => body.to_vec(),
            Kind::Webhook => {
                let mut value: Value = serde_json::from_str(&self.template)?;
                interpolate(&mut value, &serde_json::from_slice(body)?, &mut 65536usize)?;
                serde_json::to_vec(&value)?
            }
            Kind::Telegram => serde_json::to_vec(&json!({"chat_id":self.recipient,"text":short}))?,
            Kind::Wecom | Kind::Dingtalk => {
                let message = String::from_utf8_lossy(&short.as_bytes()[..short.len().min(1900)]);
                serde_json::to_vec(&json!({"msgtype":"text","text":{"content":message}}))?
            }
            Kind::Feishu => {
                serde_json::to_vec(&json!({"msg_type":"text","content":{"text":short}}))?
            }
            Kind::Bark => serde_json::to_vec(&json!({"title":"Armilore","body":short}))?,
            Kind::Smtp => anyhow::bail!("SMTP uses a separate transport"),
        };
        ensure!(data.len() <= 128 * 1024, "webhook body too large");
        let mut req = HttpRequest::new("POST", url.as_str())
            .header("content-type", "application/json")
            .header("idempotency-key", event);
        if !self.token.is_empty() {
            req = req.header("authorization", format!("Bearer {}", self.token))
        }
        if !self.signing_key.is_empty() {
            let mut mac = Hmac::<sha2::Sha256>::new_from_slice(self.signing_key.as_bytes())?;
            mac.update(&data);
            req = req.header(
                "x-armilore-signature",
                format!("sha256={}", hex::encode(mac.finalize().into_bytes())),
            );
        }
        req.block_private_ips = true;
        req.timeout_secs = 10;
        req.max_response_bytes = 64 * 1024;
        Ok(req.body(data))
    }

    pub(super) fn accepted(&self, res: &HttpResponse) -> bool {
        if self.kind == Kind::Webhook {
            return true;
        }
        let Ok(body) = serde_json::from_slice::<Value>(&res.body) else {
            return false;
        };
        match self.kind {
            Kind::Wecom | Kind::Dingtalk => body["errcode"] == 0,
            Kind::Feishu => body["code"] == 0 || body["StatusCode"] == 0,
            Kind::Telegram => body["ok"] == true,
            Kind::Bark => body["code"] == 200,
            _ => false,
        }
    }
}

// Substitute only JSON string values. No evaluation, URL or header interpolation.
fn interpolate(value: &mut Value, event: &Value, budget: &mut usize) -> Result<()> {
    match value {
        Value::Object(o) => {
            for v in o.values_mut() {
                interpolate(v, event, budget)?
            }
        }
        Value::Array(a) => {
            for v in a {
                interpolate(v, event, budget)?
            }
        }
        Value::String(s) => {
            let mut out = String::new();
            let mut rest = s.as_str();
            while let Some((before, after)) = rest.split_once("{{") {
                out.push_str(before);
                let Some((field, next)) = after.split_once("}}") else {
                    anyhow::bail!("unclosed placeholder")
                };
                let item = if field == "payload" {
                    event
                } else {
                    &event[field]
                };
                match item {
                    Value::String(text) => out.push_str(text),
                    Value::Null => {}
                    v => out.push_str(&v.to_string()),
                }
                ensure!(out.len() <= *budget, "template expansion too large");
                rest = next;
            }
            out.push_str(rest);
            ensure!(out.len() <= *budget, "template expansion too large");
            *budget -= out.len();
            *s = out;
        }
        _ => {}
    }
    Ok(())
}
