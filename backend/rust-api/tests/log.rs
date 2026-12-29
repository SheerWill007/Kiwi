//! What is written down about a request, and above all what is not.
//!
//! This has a file of its own, because `tracing` decides only once for each place in the code whether anybody listens.
//! Another test at the same time could answer that with no.

#![allow(clippy::unwrap_used, reason = "a failed unwrap is a failed test")]

mod support;

use std::{
    io::Write,
    sync::{Arc, Mutex},
};

use axum::http::Method;
use rust_api::Purpose;
use serde_json::json;
use sqlx::PgPool;
use support::{Api, FakeNode, Wallet, on_node};
use tracing_subscriber::fmt::MakeWriter;

/// Collects what the program writes into its log.
#[derive(Clone, Default)]
struct Log(Arc<Mutex<Vec<u8>>>);

impl Write for Log {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> MakeWriter<'a> for Log {
    type Writer = Self;

    fn make_writer(&'a self) -> Self {
        self.clone()
    }
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn the_log_never_says_who_did_something(pool: PgPool) {
    let log = Log::default();
    let subscriber = tracing_subscriber::fmt()
        .json()
        .with_max_level(tracing::Level::TRACE)
        .with_writer(log.clone());
    let _guard = tracing::subscriber::set_default(subscriber.finish());

    // A node that has nothing useful to say, so that there are errors as well.
    let (_, node) = FakeNode::start(1).await;
    let api = Api::with(pool.clone(), on_node(&node, &[1]), |name| match name {
        "KIWI_ALCHEMY_KEY" => Some("a-key-of-the-operator".to_owned()),
        // Nobody is there. The error that this causes would like to repeat the whole address.
        "KIWI_ALCHEMY_URL" => Some("http://127.0.0.1:9".to_owned()),
        _ => None,
    })
    .await;
    let challenge = api.challenge().await;
    let mut wallet = Wallet::new(1);
    let input = wallet.sign_in(&api.app.config.public_url, Purpose::Account, &challenge);
    let (_, session) = api.post("/auth/sessions", input.clone()).await;
    wallet.token = Some(session["token"].as_str().unwrap().to_owned());
    support::pay(&pool, wallet.address, 1, 100, 0, None).await;
    let hash = "0x".to_owned() + &"ab".repeat(32);
    let secret = json!({ "basedOn": 0, "contents": "c0ffee" });
    for (method, path, body) in [
        (Method::GET, "/account/transfers?limit=5", None),
        (Method::GET, "/account/portfolio", None),
        (Method::GET, "/account/nfts?chainId=1", None),
        (
            Method::GET,
            "/account/nfts/1/0x1111111111111111111111111111111111111111/4711/picture",
            None,
        ),
        (Method::GET, "/prices", None),
        (Method::GET, "/tokens?chainId=1&text=very+private", None),
        (
            Method::POST,
            "/account/transactions",
            Some(json!({ "chainId": 1, "hash": hash })),
        ),
        (Method::PUT, "/metadata", Some(secret)),
        (Method::GET, "/somewhere/else", None),
        (Method::DELETE, "/me", None),
    ] {
        api.ask(&wallet, method, path, body).await;
    }
    // A mistake that the database refuses. Its own message would repeat the address.
    let refused =
        sqlx::query("INSERT INTO accounts (address, user_id) VALUES ($1, gen_random_uuid())")
            .bind(wallet.address.as_slice())
            .execute(&pool)
            .await
            .unwrap_err();
    let _ = rust_api::ErrorCode::from(refused);

    let text = String::from_utf8(log.0.lock().unwrap().clone())
        .unwrap()
        .to_lowercase();
    let own: Vec<_> = text
        .lines()
        .filter(|line| line.contains("rust_api") || line.contains("common"))
        .collect();
    assert!(
        own.iter()
            .any(|line| line.contains("/api/v1/account/transfers")),
        "nothing was logged: {text}"
    );
    assert!(own.iter().any(|line| line.contains("the database refused")));
    assert!(
        own.iter()
            .any(|line| line.contains("/api/v1/account/nfts/{chainid}/{contract}/{id}/picture"))
    );
    assert!(
        own.iter()
            .any(|line| line.contains("nft_provider") && line.contains("warn")),
        "the operator hears that the company does not answer"
    );
    assert!(
        own.iter().any(|line| line.contains("127.0.0.1")),
        "the host of the node is named"
    );
    let private = [
        wallet.address.to_string(),
        alloy_primitives::hex::encode(wallet.address),
        wallet.token.clone().unwrap(),
        challenge.nonce,
        input["signature"].as_str().unwrap().to_owned(),
        hash,
        "c0ffee".to_owned(),
        "very+private".to_owned(),
        "a-secret-key".to_owned(),
        "a-key-of-the-operator".to_owned(),
        "11111111".to_owned(),
        "4711".to_owned(),
        "192.0.2.1".to_owned(),
        "somewhere".to_owned(),
    ];
    for word in private {
        let word = word.to_lowercase();
        assert!(
            !own.iter().any(|line| line.contains(&word)),
            "the log contains {word}"
        );
    }
}
