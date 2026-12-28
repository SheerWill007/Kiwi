#![allow(clippy::unwrap_used, reason = "a failed unwrap is a failed test")]

use axum::{
    body::Body,
    http::{Method, Request, StatusCode, header},
};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

async fn call(method: Method, path: &str) -> (StatusCode, Value) {
    let request = Request::builder()
        .method(method)
        .uri(path)
        .body(Body::empty())
        .unwrap();
    let response = rust_api::router().oneshot(request).await.unwrap();
    let status = response.status();
    assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
    let bytes = response.into_body().collect().await.unwrap().to_bytes();

    (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn health_reports_status_and_version() {
    let (status, body) = call(Method::GET, "/api/v1/health").await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") })
    );
}

#[tokio::test]
async fn unknown_paths_use_the_error_format() {
    for path in ["/", "/api/v1/nope", "/api/v2/health"] {
        let (status, body) = call(Method::GET, path).await;

        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body["code"], "not_found");
        assert!(body["message"].is_string());
    }
}

#[tokio::test]
async fn wrong_methods_use_the_error_format() {
    let (status, body) = call(Method::POST, "/api/v1/health").await;

    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(body["code"], "method_not_allowed");
}

#[test]
fn openapi_file_is_up_to_date() {
    let committed = include_str!("../openapi.json").replace("\r\n", "\n");
    let current = rust_api::openapi().to_pretty_json().unwrap() + "\n";

    assert!(
        committed == current,
        "openapi.json is out of date. Run: cargo run --bin export-openapi"
    );
}

/// Collects every property and parameter name in the API description.
fn field_names(value: &Value, names: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            if let Some(Value::Object(properties)) = map.get("properties") {
                names.extend(properties.keys().cloned());
            }
            if let (Some(Value::String(name)), Some(_)) = (map.get("name"), map.get("in")) {
                names.push(name.clone());
            }
            map.values().for_each(|child| field_names(child, names));
        }
        Value::Array(items) => items.iter().for_each(|child| field_names(child, names)),
        _ => {}
    }
}

fn looks_like_a_secret(name: &str) -> bool {
    let name = name.to_lowercase().replace(['_', '-'], "");

    [
        "mnemonic",
        "passphrase",
        "password",
        "privatekey",
        "recoveryphrase",
        "secret",
        "seed",
        "vault",
    ]
    .iter()
    .any(|word| name.contains(word))
}

#[test]
fn no_endpoint_has_a_field_for_wallet_secrets() {
    let api = serde_json::to_value(rust_api::openapi()).unwrap();
    let mut names = Vec::new();
    field_names(&api, &mut names);

    assert!(names.contains(&"version".to_owned()), "found no fields");
    let forbidden: Vec<_> = names.iter().filter(|n| looks_like_a_secret(n)).collect();
    assert!(forbidden.is_empty(), "fields to remove: {forbidden:?}");
}

#[test]
fn the_secret_check_notices_secrets() {
    for name in [
        "mnemonic",
        "private_key",
        "privateKey",
        "recovery-phrase",
        "walletPassword",
        "encrypted_vault",
    ] {
        assert!(looks_like_a_secret(name), "{name} was not noticed");
    }
}
