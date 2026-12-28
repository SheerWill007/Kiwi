//! Encrypted names and settings. The server cannot read them, so it only has to keep them apart and in order.

#![allow(clippy::unwrap_used, reason = "a failed unwrap is a failed test")]

mod support;

use axum::http::{Method, StatusCode};
use rust_api::Purpose;
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{Api, Wallet};

const PATH: &str = "/metadata";

async fn signed_in(api: &Api, number: u64) -> Wallet {
    let mut wallet = Wallet::new(number);
    api.sign_in(&mut wallet, Purpose::Metadata).await;
    wallet
}

async fn store(api: &Api, wallet: &Wallet, based_on: i64, contents: &str) -> (StatusCode, Value) {
    api.ask(
        wallet,
        Method::PUT,
        PATH,
        Some(json!({ "basedOn": based_on, "contents": contents })),
    )
    .await
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn another_device_gets_exactly_what_was_stored(pool: PgPool) {
    let api = Api::start(pool).await;
    let (phone, laptop, stranger) = (
        signed_in(&api, 1).await,
        signed_in(&api, 1).await,
        signed_in(&api, 2).await,
    );
    assert_eq!(
        api.ask(&phone, Method::GET, PATH, None).await.0,
        StatusCode::NOT_FOUND
    );

    assert_eq!(
        store(&api, &phone, 0, "00ff").await,
        (StatusCode::OK, json!({ "version": 1 }))
    );

    let (_, found) = api.ask(&laptop, Method::GET, PATH, None).await;
    assert_eq!(found, json!({ "version": 1, "contents": "00ff" }));
    assert_eq!(
        api.ask(&stranger, Method::GET, PATH, None).await.0,
        StatusCode::NOT_FOUND
    );

    assert_eq!(
        api.ask(&laptop, Method::DELETE, PATH, None).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        api.ask(&phone, Method::GET, PATH, None).await.0,
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn two_devices_cannot_undo_each_others_changes(pool: PgPool) {
    let api = Api::start(pool).await;
    let (phone, laptop) = (signed_in(&api, 1).await, signed_in(&api, 1).await);

    // Both start with nothing, at the same moment.
    let (one, two) = tokio::join!(store(&api, &phone, 0, "01"), store(&api, &laptop, 0, "02"));
    let mut statuses = [one.0, two.0];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::OK, StatusCode::CONFLICT]);

    // Both change the same version, at the same moment.
    let attempts = (0..10).map(|_| store(&api, &phone, 1, "03"));
    let results = futures_util::future::join_all(attempts).await;
    assert_eq!(
        results
            .iter()
            .filter(|(status, _)| *status == StatusCode::OK)
            .count(),
        1
    );
    assert_eq!(
        api.ask(&laptop, Method::GET, PATH, None).await.1,
        json!({ "version": 2, "contents": "03" })
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn nonsense_is_refused(pool: PgPool) {
    let api = Api::start(pool).await;
    let wallet = signed_in(&api, 1).await;

    for (contents, status) in [
        ("", StatusCode::BAD_REQUEST),
        ("not hexadecimal", StatusCode::BAD_REQUEST),
        (&"00".repeat(262_145), StatusCode::PAYLOAD_TOO_LARGE),
        (&"00".repeat(262_144), StatusCode::OK),
    ] {
        assert_eq!(store(&api, &wallet, 0, contents).await.0, status);
    }
    assert_eq!(store(&api, &wallet, 7, "00").await.0, StatusCode::CONFLICT);
}
