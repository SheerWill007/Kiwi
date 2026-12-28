//! What every request has to pass.

#![allow(clippy::unwrap_used, reason = "a failed unwrap is a failed test")]

mod support;

use std::net::SocketAddr;

use axum::{
    body::Body,
    extract::ConnectInfo,
    http::{Method, Request, StatusCode, header},
};
use rust_api::Purpose;
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{Api, Wallet, request};

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn every_failure_has_the_same_shape(pool: PgPool) {
    let api = Api::start(pool).await;
    let wallet = api.connected(1).await;
    let token = wallet.token.as_deref();
    let raw = |body: &str, kind: &str| {
        let request = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/auth/sessions");
        request
            .header(header::CONTENT_TYPE, kind)
            .body(Body::from(body.to_owned()))
            .unwrap()
    };
    let too_large = json!({ "basedOn": 0, "contents": "00".repeat(700 * 1024) });

    for (request, status, code) in [
        (
            request(Method::GET, "/nope", None, None),
            StatusCode::NOT_FOUND,
            "not_found",
        ),
        (
            request(Method::DELETE, "/health", None, None),
            StatusCode::METHOD_NOT_ALLOWED,
            "method_not_allowed",
        ),
        (
            raw("{", "application/json"),
            StatusCode::BAD_REQUEST,
            "invalid_request",
        ),
        (
            raw("{}", "application/json"),
            StatusCode::BAD_REQUEST,
            "invalid_request",
        ),
        (
            raw("a=b", "application/x-www-form-urlencoded"),
            StatusCode::BAD_REQUEST,
            "invalid_request",
        ),
        (
            request(Method::GET, "/tokens?chainId=x", None, None),
            StatusCode::BAD_REQUEST,
            "invalid_request",
        ),
        (
            request(Method::POST, "/rpc/x", None, Some(json!({}))),
            StatusCode::NOT_FOUND,
            "not_found",
        ),
        (
            request(Method::PUT, "/metadata", token, Some(too_large)),
            StatusCode::PAYLOAD_TOO_LARGE,
            "too_large",
        ),
        (
            request(Method::GET, "/live", None, None),
            StatusCode::BAD_REQUEST,
            "invalid_request",
        ),
    ] {
        let path = request.uri().clone();
        let (found, headers, body) = api.send_for_all(request).await;

        assert_eq!((found, &body["code"]), (status, &json!(code)), "{path}");
        assert!(body["message"].is_string());
        assert_eq!(headers[header::CONTENT_TYPE], "application/json");
        assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    }
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn an_unknown_field_is_refused_so_that_nothing_is_sent_by_mistake(pool: PgPool) {
    let api = Api::start(pool).await;
    let challenge = api.challenge().await;
    let mut input =
        Wallet::new(1).sign_in(&api.app.config.public_url, Purpose::Account, &challenge);
    input["password"] = json!("a password that does not belong here");

    assert_eq!(
        api.post("/auth/sessions", input).await.0,
        StatusCode::BAD_REQUEST
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn a_client_that_asks_too_often_has_to_wait_and_others_do_not(pool: PgPool) {
    let api = Api::start(pool).await;
    let from = |client: [u8; 4]| {
        let mut request = request(Method::POST, "/auth/challenges", None, Some(Value::Null));
        request
            .extensions_mut()
            .insert(ConnectInfo(SocketAddr::from((client, 1))));
        request
    };

    for _ in 0..20 {
        assert_eq!(api.send(from([1, 1, 1, 1])).await.0, StatusCode::CREATED);
    }
    let (status, headers, body) = api.send_for_all(from([1, 1, 1, 1])).await;

    assert_eq!(
        (status, &body["code"]),
        (StatusCode::TOO_MANY_REQUESTS, &json!("too_many_requests"))
    );
    assert_eq!(headers[header::RETRY_AFTER], "60");
    assert_eq!(api.send(from([2, 2, 2, 2])).await.0, StatusCode::CREATED);
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn a_foreign_website_cannot_change_anything(pool: PgPool) {
    let networks = common::networks::known();
    let api = Api::with(pool, networks, |name| {
        (name == "KIWI_ALLOWED_ORIGINS").then(|| "https://kiwi.example".to_owned())
    })
    .await;
    let from = async |method: Method, origin: Option<&str>| {
        let mut request = request(method, "/auth/challenges", None, None);
        if let Some(origin) = origin {
            request
                .headers_mut()
                .insert(header::ORIGIN, origin.parse().unwrap());
        }
        let (status, headers, _) = api.send_for_all(request).await;
        (
            status,
            headers
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .map(|value| value.to_str().unwrap().to_owned()),
        )
    };

    for allowed in [
        "https://kiwi.example",
        "chrome-extension://abcdefghijklmnop",
    ] {
        assert_eq!(
            from(Method::POST, Some(allowed)).await,
            (StatusCode::CREATED, Some(allowed.to_owned()))
        );
    }
    // No browser at all, such as another program.
    assert_eq!(from(Method::POST, None).await.0, StatusCode::CREATED);
    for foreign in [
        "https://evil.example",
        "https://kiwi.example.evil.example",
        "http://kiwi.example",
        "null",
    ] {
        assert_eq!(
            from(Method::POST, Some(foreign)).await,
            (StatusCode::FORBIDDEN, None),
            "{foreign}"
        );
    }
}
