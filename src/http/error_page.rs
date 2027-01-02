//! Self-contained access errors. Neither page includes request or panel configuration data.

use axum::body::Body;
use axum::extract::Request;
use axum::http::{Method, Response, StatusCode, header};
use std::sync::LazyLock;

pub(super) fn entrance_error(req: &Request, code: u16) -> Response<Body> {
    if code == 0 {
        return restricted(req, StatusCode::NOT_FOUND);
    }
    let (status, title, message) = match code {
        400 => (
            StatusCode::BAD_REQUEST,
            "Bad Request",
            "The request could not be processed.",
        ),
        403 => (
            StatusCode::FORBIDDEN,
            "Forbidden",
            "Access to this resource is denied.",
        ),
        444 => {
            return Response::builder()
                .status(444)
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::empty())
                .unwrap();
        }
        500 => (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Internal Server Error",
            "The server could not complete this request.",
        ),
        _ => (
            StatusCode::NOT_FOUND,
            "Not Found",
            "The requested resource could not be found.",
        ),
    };
    let label = format!("{} · {title}", status.as_u16());
    let html = wants_html(req);
    let body = if !html {
        format!("{} {title}", status.as_u16())
    } else if code == 1 {
        "<!doctype html><html lang=\"en\"><title>404 Not Found</title><body><h1>404 Not Found</h1><hr></body></html>".to_string()
    } else {
        render(&label, title, message, "", "")
    };
    Response::builder()
        .status(status)
        .header(header::CACHE_CONTROL, "no-store")
        .header(
            header::CONTENT_TYPE,
            if html {
                "text/html; charset=utf-8"
            } else {
                "text/plain; charset=utf-8"
            },
        )
        .body(Body::from(body))
        .unwrap()
}

pub(super) fn restricted(req: &Request, status: StatusCode) -> Response<Body> {
    let html = wants_html(req);
    let mime = if html {
        "text/html; charset=utf-8"
    } else {
        "text/plain; charset=utf-8"
    };
    let body = match (status, html) {
        (StatusCode::FORBIDDEN, true) => DOMAIN_PAGE.as_str(),
        (StatusCode::FORBIDDEN, false) => "403 Forbidden",
        (_, true) => ENTRANCE_PAGE.as_str(),
        (_, false) => "404 Not Found",
    };
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(body))
        .unwrap()
}

fn wants_html(req: &Request) -> bool {
    // Both /api/... and the legacy /{entrance}/api/... are machine endpoints.
    let path = req.uri().path().trim_start_matches('/');
    if path.split('/').take(2).any(|part| part == "api") {
        return false;
    }

    let headers = req.headers();
    let mut wildcard = !headers.contains_key(header::ACCEPT);
    for value in headers.get_all(header::ACCEPT) {
        for media in value.to_str().unwrap_or_default().split(',') {
            let mut parts = media.split(';').map(str::trim);
            let mime = parts.next().unwrap_or_default();
            let accepted = !parts.any(|part| {
                part.split_once('=').is_some_and(|(name, value)| {
                    name.trim().eq_ignore_ascii_case("q") && value.trim().parse::<f32>() == Ok(0.0)
                })
            });
            if mime.eq_ignore_ascii_case("text/html") {
                return accepted;
            }
            wildcard |= mime == "*/*" && accepted;
        }
    }
    wildcard
        && req.method() == Method::GET
        && (headers
            .get("sec-fetch-mode")
            .is_some_and(|v| v == "navigate")
            || headers
                .get("sec-fetch-dest")
                .is_some_and(|v| v == "document"))
}

static ENTRANCE_PAGE: LazyLock<String> = LazyLock::new(|| {
    render(
        "404 · Access Restricted",
        "Secure Entrance Required",
        "This server panel is protected by a security entrance. Open it using your full entrance URL.",
        "View current entrance via SSH",
        "<small>Need a new path? Run <code>armilore reset-entrance</code>.</small>",
    )
});

static DOMAIN_PAGE: LazyLock<String> = LazyLock::new(|| {
    render(
        "403 · Domain Restricted",
        "Domain Access Restricted",
        "Direct access from this host is disabled. Open the panel using its bound domain name.",
        "View panel listener &amp; domain settings via SSH",
        "",
    )
});

fn render(badge: &str, title: &str, message: &str, label: &str, hint: &str) -> String {
    let command = if label.is_empty() {
        String::new()
    } else {
        format!(r#"<div class="command">{label}<code>armilore status</code></div>"#)
    };
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>{STYLE}</style>
</head>
<body>
<main>
  <div class="mark">
    <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor"
         stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 2 3.5 5v6c0 5.2 3.8 8.8 8.5 11 4.7-2.2 8.5-5.8 8.5-11V5L12 2Z"/>
      <rect x="8.5" y="10.5" width="7" height="5.5" rx="1.2"/>
      <path d="M10 10.5v-2a2 2 0 0 1 4 0v2"/>
    </svg>
  </div>
  <span>{badge}</span>
  <h1>{title}</h1>
  <p>{message}</p>
  {command}
  {hint}
</main>
</body>
</html>"#
    )
}

const STYLE: &str = r#"
:root {
  color-scheme: light dark;
  --canvas: #f5f5f7; --card: #ffffff; --line: #e4e4e9; --soft: #f5f5f7;
  --text: #1c1d22; --muted: #60616c; --tint: #edf2ff; --ink: #3d5bb2;
}
@media (prefers-color-scheme: dark) {
  :root {
    --canvas: #101114; --card: #1c1f24; --line: rgba(255,255,255,0.08); --soft: #262930;
    --text: #f5f5f7; --muted: #b6bac4; --tint: #293349; --ink: #abc6ff;
  }
}
* { box-sizing: border-box }
body {
  margin: 0; min-height: 100vh; min-height: 100svh; display: grid; place-items: center;
  padding: 20px; background: var(--canvas); color: var(--text);
  font: 15px/1.55 system-ui, -apple-system, sans-serif;
}
main {
  width: min(100%, 460px); min-width: 0; padding: clamp(22px, 5vw, 40px);
  text-align: center; overflow-wrap: anywhere;
  background: var(--card); border: 1px solid var(--line); border-radius: 16px;
  box-shadow: 0 12px 36px rgba(16,18,24,.05), 0 2px 6px rgba(16,18,24,.03);
}
.mark {
  display: grid; place-items: center; margin: 0 auto 18px; width: 62px; height: 62px;
  border-radius: 50%; color: var(--ink); background: var(--tint);
}
span {
  display: inline-block; padding: 4px 11px; font-size: 12px; font-weight: 600;
  border-radius: 999px; color: var(--muted); background: var(--soft);
}
h1 { margin: 14px 0 10px; font-size: clamp(22px, 5vw, 26px); line-height: 1.2; letter-spacing: -.03em }
p { margin: 0; color: var(--muted); text-wrap: pretty }
.command {
  margin-top: 26px; padding: 15px 18px; border-radius: 10px; background: var(--soft);
  text-align: left; font-size: 13px; color: var(--muted);
}
code {
  font-family: ui-monospace, "SFMono-Regular", Consolas, monospace;
  color: var(--text); -webkit-user-select: all; user-select: all;
}
.command code { display: block; margin-top: 5px; font-size: 15px; font-weight: 600 }
small { display: block; margin-top: 16px; color: var(--muted) }
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_page_navigations_and_html_clients_receive_the_card() {
        for (path, accept, html) in [
            ("/login", "text/html,application/xhtml+xml", true),
            ("/", "*/*", false),
            ("/", "text/html;q=0,*/*", false),
            ("/api/v1/overview", "text/html", false),
            ("/old-path/api/v1/mcp/rpc", "text/html", false),
        ] {
            let req = Request::builder()
                .uri(path)
                .header(header::ACCEPT, accept)
                .body(Body::empty())
                .unwrap();
            assert_eq!(wants_html(&req), html);
        }
        let req = Request::builder()
            .header("sec-fetch-mode", "navigate")
            .body(Body::empty())
            .unwrap();
        for status in [StatusCode::FORBIDDEN, StatusCode::NOT_FOUND] {
            let response = restricted(&req, status);
            assert_eq!(response.status(), status);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
            assert_eq!(
                response.headers()[header::CONTENT_TYPE],
                "text/html; charset=utf-8"
            );
        }
    }
}
