//! The description of the API, which the wallet's types are made from.

#![allow(clippy::unwrap_used, reason = "a failed unwrap is a failed test")]

use serde_json::Value;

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

    assert!(
        names.len() > 40 && names.contains(&"signature".to_owned()),
        "found too few fields"
    );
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
