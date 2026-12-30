//! The React SPA, embedded from `web/dist` at build time. Unknown paths get `index.html`
//! with a `<base href="/{entrance}/">`, so client-side routes work under the entrance.

use crate::state::AppState;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, Response, StatusCode, header};
use axum::response::IntoResponse;
use flate2::read::GzDecoder;
use rust_embed::Embed;
use std::io::Read;

#[derive(Embed)]
#[folder = "web/dist"]
struct WebAssets;

pub async fn root(State(state): State<AppState>, headers: HeaderMap) -> Response<Body> {
    serve_spa(&state, "", accepts_gzip(&headers))
}

pub async fn catchall(
    State(state): State<AppState>,
    Path((_entrance, path)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response<Body> {
    serve_spa(&state, &path, accepts_gzip(&headers))
}

fn accepts_gzip(headers: &HeaderMap) -> bool {
    headers
        .get(header::ACCEPT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.split(',').any(|part| {
                part.trim()
                    .split(';')
                    .next()
                    .unwrap_or("")
                    .eq_ignore_ascii_case("gzip")
            })
        })
}

fn lookup_asset(path: &str, client_gzip: bool) -> Option<(Vec<u8>, bool)> {
    // Prefer build-time precompressed `.gz` asset from vite-plugin-compression2.
    let gz_path = format!("{path}.gz");
    if let Some(gz) = WebAssets::get(&gz_path) {
        if client_gzip {
            return Some((gz.data.into_owned(), true));
        }
        let mut decoder = GzDecoder::new(gz.data.as_ref());
        let mut plain = Vec::new();
        if decoder.read_to_end(&mut plain).is_ok() {
            return Some((plain, false));
        }
    }
    WebAssets::get(path).map(|f| (f.data.into_owned(), false))
}

fn serve_spa(state: &AppState, rel_path: &str, client_gzip: bool) -> Response<Body> {
    let trimmed = rel_path.trim_start_matches('/');
    if trimmed == "license.txt" {
        return crate::config::LICENSE_TEXT.into_response();
    }

    // Strict 404 for missing static assets so the browser never parses HTML as JS or CSS.
    if trimmed.starts_with("assets/")
        || trimmed.ends_with(".js")
        || trimmed.ends_with(".css")
        || trimmed.ends_with(".map")
    {
        return match lookup_asset(trimmed, client_gzip) {
            Some((bytes, is_gzip)) => asset_response(trimmed, bytes, is_gzip),
            None => Response::builder()
                .status(StatusCode::NOT_FOUND)
                .body(Body::from("asset not found"))
                .unwrap(),
        };
    }

    if !matches!(trimmed, "" | "index.html")
        && let Some((bytes, is_gzip)) = lookup_asset(trimmed, client_gzip)
    {
        return asset_response(trimmed, bytes, is_gzip);
    }

    match WebAssets::get("index.html") {
        Some(file) => {
            let entrance = state.entrance();
            let locale = state
                .config
                .read()
                .ok()
                .map(|cfg| cfg.locale.clone())
                .filter(|tag| {
                    !tag.is_empty()
                        && tag.len() <= 35
                        && tag.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                })
                .unwrap_or_else(|| "zh-CN".to_string());
            let html = String::from_utf8_lossy(file.data.as_ref()).replacen(
                r#"<html lang="zh-CN">"#,
                &format!(r#"<html lang="{locale}">"#),
                1,
            );
            let base_tag = format!("<base href=\"/{entrance}/\" />");
            let injected = if html.contains("<head>") {
                html.replacen("<head>", &format!("<head>\n    {base_tag}"), 1)
            } else {
                html
            };
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::from(injected))
                .unwrap()
        }
        None => Response::builder()
            .status(StatusCode::SERVICE_UNAVAILABLE)
            .body(Body::from("Armilore UI bundle missing"))
            .unwrap(),
    }
}

/// Hashed files under `assets/` are cached for a year; other files for an hour.
fn asset_response(path: &str, bytes: Vec<u8>, is_gzip: bool) -> Response<Body> {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let cache = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=3600"
    };
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_str(mime.as_ref())
                .unwrap_or(HeaderValue::from_static("application/octet-stream")),
        )
        .header(header::CACHE_CONTROL, cache)
        .header(header::VARY, "Accept-Encoding");
    if is_gzip {
        builder = builder.header(header::CONTENT_ENCODING, "gzip");
    }
    builder.body(Body::from(bytes)).unwrap()
}
