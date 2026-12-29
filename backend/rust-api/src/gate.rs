//! What every request has to pass, whatever it asks for.

use std::{
    future::ready,
    net::{IpAddr, Ipv6Addr, SocketAddr},
    time::{Duration, Instant},
};

use axum::{
    extract::{ConnectInfo, FromRequest, FromRequestParts, MatchedPath, Request, State},
    http::{HeaderMap, HeaderValue, Method, header, request::Parts},
    middleware::Next,
    response::{IntoResponse, Response},
};
use tower_http::cors::{AllowOrigin, CorsLayer};

use crate::{app::App, config::Config, error::ErrorCode};

/// The wallet waits eight seconds for a server. After that nobody reads the answer.
const TIMEOUT: Duration = Duration::from_secs(15);
const MINUTE: Duration = Duration::from_mins(1);
/// How often one client may ask in a minute.
const REQUESTS: u64 = 240;
/// The same for pictures. A long gallery has hundreds, and they must not use up what the rest of the wallet needs.
const PICTURES: u64 = 600;

/// The body of a request. In contrast to the one of axum, a mistake is reported in our own format.
#[derive(FromRequest)]
#[from_request(via(axum::Json), rejection(ErrorCode))]
pub struct Body<T>(pub T);

/// The part of an address after the question mark.
#[derive(FromRequestParts)]
#[from_request(via(axum::extract::Query), rejection(ErrorCode))]
pub struct Query<T>(pub T);

/// A part of the path.
#[derive(FromRequestParts)]
#[from_request(via(axum::extract::Path), rejection(ErrorCode))]
pub struct Path<T>(pub T);

/// Notes what was asked and how it went, and never for whom: no address, no token, not even the path as it was sent.
pub async fn note(request: Request, next: Next) -> Response {
    let method = request.method().clone();
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map_or("unknown", MatchedPath::as_str)
        .to_owned();
    let start = Instant::now();
    let response = next.run(request).await;
    let took = u64::try_from(start.elapsed().as_millis()).unwrap_or(u64::MAX);
    tracing::info!(%method, route, status = response.status().as_u16(), took, "answered");
    response
}

/// Gives up on what takes too long.
pub async fn limit_time(request: Request, next: Next) -> Response {
    match tokio::time::timeout(TIMEOUT, next.run(request)).await {
        Ok(response) => response,
        Err(_) => ErrorCode::Unavailable.into_response(),
    }
}

/// Says no to a client that asks too often.
pub async fn limit_requests(State(app): State<App>, request: Request, next: Next) -> Response {
    let peer = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0.ip());
    let is_picture = request
        .extensions()
        .get::<MatchedPath>()
        .is_some_and(|route| route.as_str().ends_with("/picture"));
    let (what, most) = if is_picture {
        ("pictures", PICTURES)
    } else {
        ("all", REQUESTS)
    };
    let client = client(&app.config, request.headers(), peer);
    match allow(&app, what, client, most).await {
        Ok(()) => next.run(request).await,
        Err(error) => error.into_response(),
    }
}

/// Counts something that a client does, and says no after too many times in a minute.
pub async fn allow(app: &App, what: &str, client: IpAddr, most: u64) -> Result<(), ErrorCode> {
    let count = app
        .cache
        .count(&format!("limit:{what}:{client}"), MINUTE)
        .await?;
    if count > most {
        Err(ErrorCode::TooManyRequests)
    } else {
        Ok(())
    }
}

/// The address of whoever asks.
#[derive(Debug, Clone, Copy)]
pub struct Client(pub IpAddr);

impl FromRequestParts<App> for Client {
    type Rejection = ErrorCode;

    fn from_request_parts(
        parts: &mut Parts,
        app: &App,
    ) -> impl Future<Output = Result<Self, ErrorCode>> {
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|info| info.0.ip());
        ready(Ok(Self(client(&app.config, &parts.headers, peer))))
    }
}

fn client(config: &Config, headers: &HeaderMap, peer: Option<IpAddr>) -> IpAddr {
    let told = config
        .client_address_header
        .as_ref()
        .and_then(|name| headers.get(name)?.to_str().ok()?.parse().ok());
    match told
        .or(peer)
        .unwrap_or(IpAddr::V6(Ipv6Addr::UNSPECIFIED))
        .to_canonical()
    {
        // One customer usually has all addresses that start alike.
        IpAddr::V6(address) => {
            let [a, b, c, d, ..] = address.segments();
            IpAddr::V6(Ipv6Addr::new(a, b, c, d, 0, 0, 0, 0))
        }
        address @ IpAddr::V4(_) => address,
    }
}

/// Refuses changes that a foreign website asks for.
///
/// Nothing here works with cookies, so another website cannot act in the name of the user in the first place. This is
/// the second lock: browsers always say which website makes a request that changes something.
pub async fn check_origin(State(app): State<App>, request: Request, next: Next) -> Response {
    let is_reading = matches!(
        *request.method(),
        Method::GET | Method::HEAD | Method::OPTIONS
    );
    let is_live = request.headers().contains_key(header::UPGRADE);
    let origin = request.headers().get(header::ORIGIN);
    if (!is_reading || is_live) && origin.is_some_and(|origin| !is_allowed(&app.config, origin)) {
        return ErrorCode::OriginNotAllowed.into_response();
    }
    next.run(request).await
}

fn is_allowed(config: &Config, origin: &HeaderValue) -> bool {
    origin.to_str().is_ok_and(|origin| {
        origin.starts_with("chrome-extension://")
            || config
                .allowed_origins
                .iter()
                .any(|allowed| allowed == origin)
    })
}

/// Tells browsers which websites may read the answers.
pub fn cors(config: &Config) -> CorsLayer {
    let config = config.clone();
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin, _| {
            is_allowed(&config, origin)
        }))
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE])
        .max_age(Duration::from_hours(1))
}

/// Answers belong to one person, and are never a page.
pub async fn add_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"),
    );
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(header: &str) -> Config {
        Config::read(|name| (name == "KIWI_CLIENT_ADDRESS_HEADER").then(|| header.to_owned()))
            .unwrap()
    }

    #[test]
    fn believes_a_header_only_if_a_proxy_writes_it() {
        let peer = Some("10.0.0.1".parse().unwrap());
        let headers = HeaderMap::from_iter([(
            "x-real-ip".parse().unwrap(),
            HeaderValue::from_static("1.2.3.4"),
        )]);

        assert_eq!(client(&config(""), &headers, peer).to_string(), "10.0.0.1");
        assert_eq!(
            client(&config("X-Real-IP"), &headers, peer).to_string(),
            "1.2.3.4"
        );
        // Nothing useful in the header.
        assert_eq!(
            client(&config("x-real-ip"), &HeaderMap::new(), peer).to_string(),
            "10.0.0.1"
        );
    }

    #[test]
    fn counts_neighbours_with_the_new_kind_of_address_together() {
        let address = |text: &str| {
            client(&config(""), &HeaderMap::new(), Some(text.parse().unwrap())).to_string()
        };

        assert_eq!(
            address("2001:db8:1:2:3:4:5:6"),
            address("2001:db8:1:2:ffff::")
        );
        assert_ne!(address("2001:db8:1:2::"), address("2001:db8:1:3::"));
        // The old kind, written like the new one.
        assert_eq!(address("::ffff:1.2.3.4"), "1.2.3.4");
    }
}
