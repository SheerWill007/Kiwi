//! Optional services for Kiwi Wallet.
//!
//! The wallet creates accounts, signs and sends without this process. Nothing here may accept a
//! recovery phrase, private key or wallet password, and `tests/description.rs` checks that.

mod account;
mod app;
mod auth;
pub mod config;
mod dapps;
mod error;
mod gate;
mod health;
mod live;
mod metadata;
mod nft_provider;
mod nfts;
mod pictures;
mod portfolio;
mod prices;
mod public;
mod session;
mod signature;
mod tokens;
mod upkeep;

use std::any::Any;

use axum::{Router, extract::DefaultBodyLimit, middleware, response::IntoResponse};
use tower_http::catch_panic::CatchPanicLayer;
use utoipa::{
    Modify, OpenApi,
    openapi::security::{Http, HttpAuthScheme, SecurityScheme},
};
use utoipa_axum::{router::OpenApiRouter, routes};

pub use app::App;
pub use auth::{Challenge, Purpose, text};
pub use error::{ErrorBody, ErrorCode};
pub use health::{HealthResponse, HealthStatus};
pub use live::LiveMessage;
pub use upkeep::{forget, make_room, start};

/// Encrypted settings are the largest thing that anybody sends: 256 KiB, in hexadecimal, and a little around it.
const MAX_BODY: usize = 600 * 1024;

#[derive(OpenApi)]
#[openapi(
    info(
        title = "Kiwi API",
        description = "Optional services for Kiwi Wallet. The wallet works without them.",
    ),
    components(schemas(ErrorBody, live::Hello, live::LiveMessage)),
    modifiers(&Token),
    tags(
        (name = "system", description = "Service status"),
        (name = "session", description = "Signing in with a signature of the wallet"),
        (name = "account", description = "What belongs to the account that signed in"),
        (name = "metadata", description = "What the wallet has encrypted for its other devices"),
        (name = "public", description = "The same for everybody"),
    )
)]
struct ApiDoc;

/// Describes how a session is proven.
struct Token;

impl Modify for Token {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        let scheme = SecurityScheme::Http(Http::new(HttpAuthScheme::Bearer));
        openapi
            .components
            .get_or_insert_default()
            .add_security_scheme("token", scheme);
    }
}

fn api() -> OpenApiRouter<App> {
    let v1 = OpenApiRouter::new()
        .routes(routes!(health::get_health))
        .routes(routes!(auth::create_challenge))
        .routes(routes!(auth::create_session, auth::delete_all_sessions))
        .routes(routes!(auth::delete_current_session))
        .routes(routes!(auth::delete_everything))
        .routes(routes!(account::get_transfers))
        .routes(routes!(account::get_approvals))
        .routes(routes!(account::follow_transaction))
        .routes(routes!(
            account::get_notifications,
            account::set_notifications
        ))
        .routes(routes!(portfolio::get_portfolio))
        .routes(routes!(nfts::get_nfts))
        .routes(routes!(nfts::get_nft_picture))
        .routes(routes!(
            metadata::get_metadata,
            metadata::set_metadata,
            metadata::delete_metadata
        ))
        .routes(routes!(dapps::get_connected_dapps))
        .routes(routes!(
            dapps::set_connected_dapps,
            dapps::delete_connected_dapps
        ))
        .routes(routes!(prices::get_prices))
        .routes(routes!(tokens::find_tokens))
        .routes(routes!(public::get_networks))
        .routes(routes!(public::ask_node))
        .routes(routes!(live::live));

    OpenApiRouter::with_openapi(ApiDoc::openapi()).nest("/api/v1", v1)
}

/// Every route the service answers.
pub fn router(app: App) -> Router {
    let (router, _) = api().split_for_parts();

    router
        .fallback(|| async { ErrorCode::NotFound })
        .method_not_allowed_fallback(|| async { ErrorCode::MethodNotAllowed })
        // The last one here is the first one that a request meets.
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .layer(middleware::from_fn(gate::limit_time))
        .layer(middleware::from_fn_with_state(
            app.clone(),
            gate::limit_requests,
        ))
        .layer(middleware::from_fn_with_state(
            app.clone(),
            gate::check_origin,
        ))
        .layer(gate::cors(&app.config))
        .layer(CatchPanicLayer::custom(|_: Box<dyn Any + Send>| {
            ErrorCode::Internal.into_response()
        }))
        .layer(middleware::from_fn(gate::add_headers))
        .layer(middleware::from_fn(gate::note))
        .with_state(app)
}

/// The API description that `packages/shared-types` turns into TypeScript.
#[must_use]
pub fn openapi() -> utoipa::openapi::OpenApi {
    let (_, openapi) = api().split_for_parts();

    openapi
}
