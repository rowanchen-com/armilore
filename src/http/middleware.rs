//! Guards applied to every route, in request order: client-IP pinning, the Origin check,
//! the bind-domain check and the entrance check. The outer response layer also covers
//! guard rejections and fallback errors.

use crate::state::AppState;
use axum::body::Body;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderValue, Response, StatusCode, header, uri::Authority};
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
    if let Ok(cfg) = state.config.read()
        && cfg.bind_domain_enabled
        && !cfg.bind_domain.is_empty()
    {
        let bound = request_authority(&req)
            .and_then(|raw| raw.parse::<Authority>().ok())
            .is_some_and(|a| {
                !a.as_str().contains('@') && a.host().eq_ignore_ascii_case(&cfg.bind_domain)
            });
        if !bound {
            return Response::builder()
                .status(StatusCode::FORBIDDEN)
                .body(Body::from("Domain access restricted"))
                .unwrap();
        }
    }
    next.run(req).await
}

/// Serves only the configured entrance: another first path segment is a plain 404, and the
/// bare `/{entrance}` redirects to `/{entrance}/` so the SPA's relative `<base href>` works.
pub async fn entrance_guard(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response<Body> {
    let expected = state.entrance();
    let path = req.uri().path();
    let seg = path.trim_start_matches('/').split('/').next().unwrap_or("");
    if seg != expected {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Body::from("404 Not Found"))
            .unwrap();
    }
    if path == format!("/{expected}") {
        return Response::builder()
            .status(StatusCode::MOVED_PERMANENTLY)
            .header(header::LOCATION, format!("/{expected}/"))
            .body(Body::empty())
            .unwrap();
    }
    next.run(req).await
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
