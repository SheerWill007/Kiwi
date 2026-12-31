//! Signing in, and everything that somebody might try to get in without it.

#![allow(clippy::unwrap_used, reason = "a failed unwrap is a failed test")]

mod support;

use axum::http::{Method, StatusCode};
use rust_api::Purpose;
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{Api, Wallet, request};

const MIGRATIONS: &sqlx::migrate::Migrator = &common::database::MIGRATIONS;

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn a_signature_opens_a_session_until_it_ends(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let wallet = api.connected(1).await;

    let (status, body) = api
        .ask(&wallet, Method::GET, "/account/transfers", None)
        .await;
    assert_eq!((status, &body["transfers"]), (StatusCode::OK, &json!([])));

    sqlx::query(
        "UPDATE user_sessions SET created_at = now() - interval '31 days', expires_at = now()",
    )
    .execute(&pool)
    .await
    .unwrap();
    let (status, body) = api
        .ask(&wallet, Method::GET, "/account/transfers", None)
        .await;
    assert_eq!(
        (status, &body["code"]),
        (StatusCode::UNAUTHORIZED, &json!("unauthorized"))
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn the_database_never_sees_the_token(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let token = api.connected(1).await.token.unwrap();

    let stored: Vec<u8> = sqlx::query_scalar("SELECT token_hash FROM user_sessions")
        .fetch_one(&pool)
        .await
        .unwrap();

    assert_eq!(token.len(), "kiwi_".len() + 64);
    assert!(!token.contains(&alloy_primitives::hex::encode(&stored)));
    // Whoever reads the database cannot sign in with what is there.
    let mut wallet = Wallet::new(1);
    wallet.token = Some(alloy_primitives::hex::encode(stored));
    assert_eq!(
        api.ask(&wallet, Method::GET, "/account/transfers", None)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn a_code_works_once_even_if_it_is_used_many_times_at_once(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let challenge = api.challenge().await;
    let input = Wallet::new(1).sign_in(&api.app.config.public_url, Purpose::Account, &challenge);

    let attempts = (0..8).map(|_| api.post("/auth/sessions", input.clone()));
    let results = futures_util::future::join_all(attempts).await;

    let worked = results
        .iter()
        .filter(|(status, _)| *status == StatusCode::CREATED)
        .count();
    assert_eq!((worked, count(&pool, "user_sessions").await), (1, 1));
    assert!(
        results.iter().all(
            |(status, body)| *status == StatusCode::CREATED || body["code"] == "sign_in_failed"
        )
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn a_signature_for_anything_else_is_worthless(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let (wallet, other) = (Wallet::new(1), Wallet::new(2));
    let server = &api.app.config.public_url;
    let elsewhere = "https://kiwi.example/".parse().unwrap();

    for (what, change) in [
        ("another server", None),
        ("another purpose", Some(("purpose", json!("metadata")))),
        (
            "another account",
            Some(("address", json!(other.address.to_checksum(None)))),
        ),
        ("a code of nobody", Some(("nonce", json!("0".repeat(32))))),
        ("a code that is none", Some(("nonce", json!("*")))),
    ] {
        let challenge = api.challenge().await;
        let mut input = match change {
            None => wallet.sign_in(&elsewhere, Purpose::Account, &challenge),
            Some(_) => wallet.sign_in(server, Purpose::Account, &challenge),
        };
        if let Some((field, value)) = change {
            input[field] = value;
        }

        let (status, body) = api.post("/auth/sessions", input).await;

        assert_eq!(
            (status, &body["code"]),
            (StatusCode::BAD_REQUEST, &json!("sign_in_failed")),
            "{what}"
        );
    }
    // Also the right signature comes too late once the code was used for a wrong one.
    let challenge = api.challenge().await;
    let mut input = wallet.sign_in(server, Purpose::Account, &challenge);
    let right = input.clone();
    input["signature"] = json!(other.sign("something"));
    assert_eq!(
        api.post("/auth/sessions", input).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        api.post("/auth/sessions", right).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(count(&pool, "users").await, 0);
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn nothing_personal_works_without_a_session(pool: PgPool) {
    let api = Api::start(pool).await;
    let description = serde_json::to_value(rust_api::openapi()).unwrap();
    let mut checked = 0;
    for (path, methods) in description["paths"].as_object().unwrap() {
        for (method, operation) in methods.as_object().unwrap() {
            if operation["security"].is_null() {
                continue;
            }
            let method: Method = method.to_uppercase().parse().unwrap();
            let path = path.strip_prefix("/api/v1").unwrap();
            for token in [None, Some(""), Some("kiwi_0000"), Some("' OR 1=1 --")] {
                let (status, body) = api
                    .send(request(method.clone(), path, token, Some(json!({}))))
                    .await;
                assert_eq!(
                    (status, &body["code"]),
                    (StatusCode::UNAUTHORIZED, &json!("unauthorized")),
                    "{method} {path}"
                );
            }
            checked += 1;
        }
    }
    assert_eq!(checked, 17);
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn everybody_sees_only_their_own(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let (one, two) = (api.connected(1).await, api.connected(2).await);
    support::pay(&pool, one.address, 1, 100, 0, None).await;

    let (_, mine) = api.ask(&one, Method::GET, "/account/transfers", None).await;
    let (_, others) = api.ask(&two, Method::GET, "/account/transfers", None).await;

    assert_eq!(mine["transfers"].as_array().unwrap().len(), 1);
    assert_eq!(others["transfers"], json!([]));
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn signing_out_works_here_or_everywhere(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let (phone, laptop, tablet) = (
        api.connected(1).await,
        api.connected(1).await,
        api.connected(1).await,
    );
    let works = async |wallet: &Wallet| {
        api.ask(wallet, Method::GET, "/account/transfers", None)
            .await
            .0
            == StatusCode::OK
    };

    let (status, _) = api
        .ask(&phone, Method::DELETE, "/auth/sessions/current", None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        (
            works(&phone).await,
            works(&laptop).await,
            works(&tablet).await
        ),
        (false, true, true)
    );

    api.ask(&laptop, Method::DELETE, "/auth/sessions", None)
        .await;
    assert_eq!((works(&laptop).await, works(&tablet).await), (false, false));
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn whoever_leaves_takes_everything_with_them(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let (leaving, staying) = (api.connected(1).await, api.connected(2).await);
    for wallet in [&leaving, &staying] {
        support::pay(&pool, wallet.address, 1, 100, 0, None).await;
    }

    let (status, body) = api.ask(&leaving, Method::DELETE, "/me", None).await;

    assert_eq!((status, body), (StatusCode::NO_CONTENT, Value::Null));
    for table in ["users", "accounts", "user_sessions", "token_transfers"] {
        assert_eq!(count(&pool, table).await, 1, "{table}");
    }
    // What is left says that somebody left, and not who.
    let named: i64 =
        sqlx::query_scalar("SELECT count(*) FROM audit_events WHERE user_id IS NOT NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((named, count(&pool, "audit_events").await), (1, 3));
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn whoever_does_not_come_back_is_forgotten(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let (regular, _gone) = (api.connected(1).await, api.connected(2).await);
    sqlx::query("UPDATE users SET last_seen_on = current_date - 91")
        .execute(&pool)
        .await
        .unwrap();
    // Any request counts as coming back.
    api.ask(&regular, Method::GET, "/account/transfers", None)
        .await;

    rust_api::forget(&pool).await.unwrap();

    let left: Vec<Vec<u8>> = sqlx::query_scalar("SELECT address FROM users")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(left, [regular.address.to_vec()]);
}

#[test]
fn the_migrations_are_part_of_the_tests() {
    assert!(MIGRATIONS.iter().count() >= 2);
}
