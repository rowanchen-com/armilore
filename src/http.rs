//! Browsers enter once and use root-relative URLs. External clients can still
//! address the API directly at `/{entrance}/api/v1`.

mod download;
mod error;
mod error_page;
mod extract;
mod handlers;
mod middleware;
mod spa;

use crate::state::AppState;
use axum::Router;
use axum::body::Body;
use axum::http::{Response, StatusCode, header};
use axum::middleware::from_fn_with_state;
use axum::routing::{any, get};
use tower_http::compression::CompressionLayer;

pub fn router(state: AppState) -> Router {
    // A root catch-all and a leading path parameter conflict in matchit.
    // Match the SPA only after the API router has declined a path.
    let spa: Router = Router::new()
        .route("/", get(spa::root))
        .route("/{*path}", get(spa::catchall))
        .with_state(state.clone());
    let inner: Router = Router::new()
        .nest("/{entrance}/api/v1", handlers::routes())
        .route("/{entrance}/api", any(api_not_found))
        .route("/{entrance}/api/", any(api_not_found))
        .route("/{entrance}/api/{*rest}", any(api_not_found))
        .fallback_service(spa)
        .with_state(state.clone());

    // This outer router has only a fallback. Its layers run before the inner
    // router matches the rewritten URI, in reverse order of registration.
    Router::new()
        .fallback_service(inner)
        .layer(from_fn_with_state(
            state.clone(),
            middleware::entrance_guard,
        ))
        .layer(from_fn_with_state(
            state.clone(),
            middleware::bind_domain_check,
        ))
        .layer(from_fn_with_state(state.clone(), middleware::origin_check))
        .layer(from_fn_with_state(state.clone(), middleware::pin_client_ip))
        .layer(CompressionLayer::new())
        .layer(from_fn_with_state(state, middleware::security_headers))
}

async fn api_not_found() -> Response<Body> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"ok":false,"error":"api route not found"}"#))
        .unwrap()
}
