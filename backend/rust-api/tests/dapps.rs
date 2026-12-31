//! The encrypted lists of connections, one for each device of a wallet.

#![allow(clippy::unwrap_used, reason = "a failed unwrap is a failed test")]

mod support;

use axum::http::{Method, StatusCode};
use rust_api::{Purpose, forget};
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{Api, Wallet};

const PATH: &str = "/connected-dapps";
const PHONE: &str = "00000000-0000-4000-8000-000000000001";
const LAPTOP: &str = "00000000-0000-4000-8000-000000000002";

async fn signed_in(api: &Api, number: u64) -> Wallet {
    let mut wallet = Wallet::new(number);
    api.sign_in(&mut wallet, Purpose::Metadata).await;
    wallet
}

async fn store(
    api: &Api,
    wallet: &Wallet,
    device: &str,
    based_on: i64,
    contents: &str,
) -> (StatusCode, Value) {
    api.ask(
        wallet,
        Method::PUT,
        &format!("{PATH}/{device}"),
        Some(json!({ "basedOn": based_on, "contents": contents })),
    )
    .await
}

/// Which devices there are, with the version and the contents of each list.
async fn lists(api: &Api, wallet: &Wallet) -> Vec<(String, i64, String)> {
    let (status, found) = api.ask(wallet, Method::GET, PATH, None).await;
    assert_eq!(status, StatusCode::OK);
    found["lists"]
        .as_array()
        .unwrap()
        .iter()
        .map(|list| {
            assert!(list["updatedAt"].as_str().unwrap().ends_with('Z'));
            (
                list["device"].as_str().unwrap().to_owned(),
                list["version"].as_i64().unwrap(),
                list["contents"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn every_device_has_its_own_list_and_sees_the_others(pool: PgPool) {
    let api = Api::start(pool).await;
    let (wallet, stranger) = (signed_in(&api, 1).await, signed_in(&api, 2).await);
    assert_eq!(lists(&api, &wallet).await, []);

    let first = (StatusCode::OK, json!({ "version": 1 }));
    assert_eq!(store(&api, &wallet, PHONE, 0, "00ff").await, first);
    assert_eq!(store(&api, &wallet, LAPTOP, 0, "aa").await, first);
    let second = (StatusCode::OK, json!({ "version": 2 }));
    assert_eq!(store(&api, &wallet, PHONE, 1, "bb").await, second);

    // The latest first.
    assert_eq!(
        lists(&api, &wallet).await,
        [
            (PHONE.to_owned(), 2, "bb".to_owned()),
            (LAPTOP.to_owned(), 1, "aa".to_owned())
        ]
    );

    // Somebody else can use the same name, and neither sees nor changes anything here.
    assert_eq!(lists(&api, &stranger).await, []);
    assert_eq!(store(&api, &stranger, PHONE, 0, "cc").await, first);
    let path = format!("{PATH}/{LAPTOP}");
    assert_eq!(
        api.ask(&stranger, Method::DELETE, &path, None).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(lists(&api, &wallet).await.len(), 2);

    assert_eq!(
        api.ask(&wallet, Method::DELETE, &path, None).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        lists(&api, &wallet).await,
        [(PHONE.to_owned(), 2, "bb".to_owned())]
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn two_windows_of_a_device_cannot_undo_each_others_changes(pool: PgPool) {
    let api = Api::start(pool).await;
    let wallet = signed_in(&api, 1).await;

    for based_on in 0..2 {
        let attempts = (0..10).map(|_| store(&api, &wallet, PHONE, based_on, "01"));
        let results = futures_util::future::join_all(attempts).await;
        let count = |wanted| {
            results
                .iter()
                .filter(|(status, _)| *status == wanted)
                .count()
        };
        assert_eq!((count(StatusCode::OK), count(StatusCode::CONFLICT)), (1, 9));
    }
    assert_eq!(
        store(&api, &wallet, LAPTOP, 1, "01").await.0,
        StatusCode::CONFLICT
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn nonsense_is_refused(pool: PgPool) {
    let api = Api::start(pool).await;
    let wallet = signed_in(&api, 1).await;

    for (device, contents, status) in [
        (PHONE, "", StatusCode::BAD_REQUEST),
        (PHONE, "not hexadecimal", StatusCode::BAD_REQUEST),
        (PHONE, &"00".repeat(65_537), StatusCode::PAYLOAD_TOO_LARGE),
        (PHONE, &"00".repeat(65_536), StatusCode::OK),
        ("my-phone", "00", StatusCode::NOT_FOUND),
    ] {
        assert_eq!(store(&api, &wallet, device, 0, contents).await.0, status);
    }
    let path = format!("{PATH}/my-phone");
    assert_eq!(
        api.ask(&wallet, Method::DELETE, &path, None).await.0,
        StatusCode::NOT_FOUND
    );
    let nobody = Wallet::new(3);
    assert_eq!(
        api.ask(&nobody, Method::GET, PATH, None).await.0,
        StatusCode::UNAUTHORIZED
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn old_devices_make_room(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let wallet = signed_in(&api, 1).await;
    let device = |number: u32| format!("00000000-0000-4000-8000-{number:012}");

    for number in 1..=20 {
        assert_eq!(
            store(&api, &wallet, &device(number), 0, "00").await.0,
            StatusCode::OK
        );
    }
    // The first one is still in use, and the second one has been silent for the longest time.
    store(&api, &wallet, &device(1), 1, "01").await;
    store(&api, &wallet, &device(21), 0, "00").await;
    let left = lists(&api, &wallet).await;
    assert_eq!(left.len(), 20);
    assert_eq!(left[0].0, device(21));
    assert!(left.iter().any(|(name, ..)| *name == device(1)));
    assert!(!left.iter().any(|(name, ..)| *name == device(2)));

    // Nobody has heard of this one for three months.
    sqlx::query("UPDATE connected_dapps SET updated_at = now() - interval '91 days' WHERE device = $1::uuid")
        .bind(device(5))
        .execute(&pool)
        .await
        .unwrap();
    forget(&pool).await.unwrap();
    let left = lists(&api, &wallet).await;
    assert_eq!(left.len(), 19);
    assert!(!left.iter().any(|(name, ..)| *name == device(5)));
}
