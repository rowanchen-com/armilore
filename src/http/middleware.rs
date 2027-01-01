//! Guards applied to every route, in request order: client-IP pinning, the Origin check,
//! the bind-domain check and the entrance check. The outer response layer also covers
//! guard rejections and fallback errors.

use super::error_page::restricted;
use crate::{auth, state::AppState};
use axum::body::Body;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderValue, Method, Response, StatusCode, Uri, header, uri::Authority};
use axum::middleware::Next;
use std::net::{Ipv6Addr, SocketAddr};

// HTTP/2 supplies :authority instead of Host. Use the same source for the
// origin check, domain binding and the browser's terminal connection policy.
fn request_authority(req: &Request) -> Option<&str> {
    req.uri()
        .authority()
        .map(Authority::as_str)
        .or_else(|| req.headers().get(header::HOST)?.to_str().ok())
}

/// Replaces any client-supplied `X-Forwarded-For` and `X-Real-IP` with the TCP peer address,
/// so audit rows and the login rate limit see the real peer.
pub async fn pin_client_ip(mut req: Request, next: Next) -> Response<Body> {
    let peer = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|p| p.0.ip().to_string())
        .unwrap_or_default();
    req.headers_mut().remove("x-forwarded-for");
    req.headers_mut().remove("x-real-ip");
    if let Ok(ip) = peer.parse() {
        req.headers_mut().insert("x-real-ip", ip);
    }
    next.run(req).await
}

/// When an `Origin` header is present it must be the panel's own `scheme://host`, else 403.
pub async fn origin_check(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response<Body> {
    if let Some(origin) = req.headers().get("origin") {
        let host = request_authority(&req).unwrap_or("");
        let scheme = if state.panel_tls.is_some() {
            "https"
        } else {
            "http"
        };
        if host.is_empty()
            || !origin
                .as_bytes()
                .eq_ignore_ascii_case(format!("{scheme}://{host}").as_bytes())
        {
            return Response::builder()
                .status(StatusCode::FORBIDDEN)
                .body(Body::empty())
                .unwrap();
        }
    }
    next.run(req).await
}

/// With a bind domain configured, the `Host` name must match it.
pub async fn bind_domain_check(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response<Body> {
    let allowed = state.config.read().is_ok_and(|cfg| {
        !cfg.bind_domain_enabled
            || cfg.bind_domain.is_empty()
            || request_authority(&req)
                .and_then(|raw| raw.parse::<Authority>().ok())
                .is_some_and(|a| {
                    !a.as_str().contains('@') && a.host().eq_ignore_ascii_case(&cfg.bind_domain)
                })
    });
    if !allowed {
        return restricted(&req, StatusCode::FORBIDDEN);
    }
    next.run(req).await
}

fn entrance_location(tail: &str, query: Option<&str>) -> String {
    // Browsers can treat a backslash as a slash in a redirect. Emit exactly
    // one leading slash, even for a malformed bookmark.
    let mut location = format!("/{}", tail.trim_start_matches(['/', '\\']));
    if let Some(query) = query {
        location.push('?');
        location.push_str(query);
    }
    location
}

fn prefixed_api_uri(uri: &Uri, entrance: &str) -> Option<Uri> {
    let mut parts = uri.clone().into_parts();
    let target = parts.path_and_query.as_ref()?.as_str();
    parts.path_and_query = Some(format!("/{entrance}{target}").parse().ok()?);
    Uri::from_parts(parts).ok()
}

/// Admit browsers before routing while preserving the original path parameters
/// for external API, metrics and MCP clients.
pub async fn entrance_guard(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Response<Body> {
    let expected = state.entrance();
    let Some(path) = req.uri().path().strip_prefix('/') else {
        return restricted(&req, StatusCode::NOT_FOUND);
    };
    let (first, tail) = path.split_once('/').unwrap_or((path, ""));
    let prefixed_api = tail == "api" || tail.starts_with("api/");
    if first == expected {
        if prefixed_api {
            return next.run(req).await;
        }
        if !matches!(*req.method(), Method::GET | Method::HEAD) {
            return restricted(&req, StatusCode::NOT_FOUND);
        }
        return Response::builder()
            .status(StatusCode::FOUND)
            .header(header::LOCATION, entrance_location(tail, req.uri().query()))
            .header(header::CACHE_CONTROL, "no-store")
            .header(
                header::SET_COOKIE,
                auth::entrance_cookie(&expected, state.panel_tls.is_some()),
            )
            .body(Body::empty())
            .unwrap();
    }

    // Never let the dynamic API route accept an obsolete or arbitrary prefix.
    if first != "api" && prefixed_api {
        return restricted(&req, StatusCode::NOT_FOUND);
    }
    let needs_cookie = !auth::has_entrance_cookie(req.headers(), &expected);
    if needs_cookie && auth::session_user(&state.db, req.headers()).is_none() {
        return restricted(&req, StatusCode::NOT_FOUND);
    }
    if first == "api" {
        let Some(uri) = prefixed_api_uri(req.uri(), &expected) else {
            return restricted(&req, StatusCode::NOT_FOUND);
        };
        *req.uri_mut() = uri;
        return next.run(req).await;
    }

    // Restore the gate on the first page load with a pre-upgrade session.
    // Subsequent asset requests and the login page after logout can use it.
    let mut response = next.run(req).await;
    if needs_cookie
        && response.status().is_success()
        && response
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v.as_bytes().starts_with(b"text/html"))
    {
        response.headers_mut().append(
            header::SET_COOKIE,
            auth::entrance_cookie(&expected, state.panel_tls.is_some()),
        );
    }
    response
}

// Some browsers do not include WebSockets in 'self'. Add the panel's exact
// host and port, never a scheme-wide ws: or wss: source or an unchecked Host.
fn page_policy(authority: Option<&str>, tls: bool) -> HeaderValue {
    const POLICY: &str = "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'";
    let Some(raw) = authority else {
        return HeaderValue::from_static(POLICY);
    };
    let Ok(parsed) = raw.parse::<Authority>() else {
        return HeaderValue::from_static(POLICY);
    };
    let host = parsed.host();
    let ipv6 = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .is_some_and(|ip| ip.parse::<Ipv6Addr>().is_ok());
    if !ipv6 && !crate::config::valid_bind_domain(host) {
        return HeaderValue::from_static(POLICY);
    }
    let scheme = if tls { "wss" } else { "ws" };
    let port = parsed.port_u16().unwrap_or(if tls { 443 } else { 80 });
    HeaderValue::from_str(&format!("{POLICY} {scheme}://{host}:{port}"))
        .unwrap_or_else(|_| HeaderValue::from_static(POLICY))
}

pub async fn security_headers(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response<Body> {
    let authority = request_authority(&req).map(str::to_owned);
    let mut response = next.run(req).await;
    let headers = response.headers_mut();
    // Keep the explicit cache policy of versioned assets, logos and downloads.
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("private, no-store"));
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    headers.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    headers.insert("x-frame-options", HeaderValue::from_static("DENY"));
    headers.insert(
        "cross-origin-opener-policy",
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        "cross-origin-resource-policy",
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        "x-permitted-cross-domain-policies",
        HeaderValue::from_static("none"),
    );
    headers.insert(
        "permissions-policy",
        HeaderValue::from_static("camera=(), geolocation=(), microphone=()"),
    );
    let html = headers
        .get(header::CONTENT_TYPE)
        .is_some_and(|value| value.as_bytes().starts_with(b"text/html"));
    // In particular, preserve the sandbox set by the application logo handler.
    headers.entry(header::CONTENT_SECURITY_POLICY).or_insert_with(|| {
        if html {
            page_policy(authority.as_deref(), state.panel_tls.is_some())
        } else {
            HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        }
    });
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redirects_stay_local_and_preserve_the_query() {
        assert_eq!(entrance_location("", None), "/");
        assert_eq!(entrance_location("", Some("tab=1")), "/?tab=1");
        assert_eq!(
            entrance_location("websites", Some("q=a%2Fb&tab=1")),
            "/websites?q=a%2Fb&tab=1"
        );
        for tail in ["/example.org", "//example.org", r"\example.org"] {
            assert_eq!(entrance_location(tail, None), "/example.org");
        }
    }

    #[test]
    fn api_prefix_preserves_authority_params_and_raw_query() {
        let uri = "https://panel.example/api/v1/files/42?q=a%2Fb&n=2"
            .parse()
            .unwrap();
        let rewritten = prefixed_api_uri(&uri, "my-panel").unwrap();
        assert_eq!(
            rewritten.to_string(),
            "https://panel.example/my-panel/api/v1/files/42?q=a%2Fb&n=2"
        );
    }
}
