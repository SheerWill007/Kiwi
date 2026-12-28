//! Optional services for Kiwi Wallet.
//!
//! The wallet creates accounts, signs and sends without this process. Nothing here may accept a
//! recovery phrase, private key or wallet password, and `tests/api.rs` checks that.

pub mod config;
mod error;
mod health;

use axum::Router;
use utoipa::OpenApi;
use utoipa_axum::{router::OpenApiRouter, routes};

pub use error::{ErrorBody, ErrorCode};
pub use health::{HealthResponse, HealthStatus};

#[derive(OpenApi)]
#[openapi(
    info(
        title = "Kiwi API",
        description = "Optional services for Kiwi Wallet. The wallet works without them.",
    ),
    components(schemas(ErrorBody)),
    tags((name = "system", description = "Service status"))
)]
struct ApiDoc;

fn api() -> OpenApiRouter {
    let v1 = OpenApiRouter::new().routes(routes!(health::get_health));

    OpenApiRouter::with_openapi(ApiDoc::openapi()).nest("/api/v1", v1)
}

/// Every route the service answers.
pub fn router() -> Router {
    let (router, _) = api().split_for_parts();

    router
        .fallback(|| async { ErrorCode::NotFound })
        .method_not_allowed_fallback(|| async { ErrorCode::MethodNotAllowed })
}

/// The API description that `packages/shared-types` turns into TypeScript.
#[must_use]
pub fn openapi() -> utoipa::openapi::OpenApi {
    let (_, openapi) = api().split_for_parts();

    openapi
}
