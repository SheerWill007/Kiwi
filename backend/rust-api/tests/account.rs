//! What somebody sees about their own account.

#![allow(clippy::unwrap_used, reason = "a failed unwrap is a failed test")]

mod support;

use alloy_primitives::{Address, Bytes, I256, U256, aliases::U80, hex};
use alloy_sol_types::SolCall;
use axum::http::{Method, StatusCode};
use common::contracts::{Erc20, Multicall3, PriceFeed};
use rust_api::{LiveMessage, Purpose};
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{Api, FakeNode, Wallet, on_node, pay};

const USDC: Address = alloy_primitives::address!("A0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn payments_come_in_pages_without_gaps_or_repetitions(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let wallet = api.connected(1).await;
    // Several of them at the same time, on two networks.
    for block in 1..=6 {
        for (chain_id, position) in [(1, 0), (1, 1), (10, 0)] {
            pay(
                &pool,
                wallet.address,
                chain_id,
                block,
                position,
                (position == 1).then_some(USDC),
            )
            .await;
        }
    }

    let (mut seen, mut path) = (Vec::new(), "/account/transfers?limit=4".to_owned());
    loop {
        let (status, page) = api.ask(&wallet, Method::GET, &path, None).await;
        assert_eq!(status, StatusCode::OK, "{page}");
        seen.extend(page["transfers"].as_array().unwrap().clone());
        let Some(next) = page["next"].as_str() else {
            break;
        };
        path = format!("/account/transfers?limit=4&before={next}");
    }

    let places: Vec<_> = seen
        .iter()
        .map(|one| {
            (
                one["block"].as_i64(),
                one["chainId"].as_i64(),
                one["token"].is_null(),
            )
        })
        .collect();
    let mut expected: Vec<_> = (1..=6)
        .flat_map(|block| {
            [
                (Some(block), Some(1), true),
                (Some(block), Some(1), false),
                (Some(block), Some(10), true),
            ]
        })
        .collect();
    expected.sort_by_key(|(block, chain_id, is_native)| {
        std::cmp::Reverse((*block, *chain_id, !*is_native))
    });
    assert_eq!(places, expected);
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn a_payment_says_everything_that_is_known(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let wallet = api.connected(1).await;
    pay(&pool, wallet.address, 1, 1_000_000, 3, Some(USDC)).await;

    let (_, page) = api
        .ask(&wallet, Method::GET, "/account/transfers?chainId=1", None)
        .await;

    assert_eq!(
        page["transfers"][0],
        json!({
            "chainId": 1,
            "transaction": format!("0x{}", "07".repeat(32)),
            "block": 1_000_000,
            "time": "1970-01-12T13:46:40Z",
            "sender": Address::repeat_byte(9).to_checksum(None),
            "recipient": wallet.address.to_checksum(None),
            "token": {
                "address": USDC.to_checksum(None),
                "symbol": "USDC",
                "name": "USD Coin",
                "decimals": 6,
                "isVerified": true
            },
            "amount": "1000000",
        })
    );
    assert!(page["since"].is_string());
    let (_, elsewhere) = api
        .ask(&wallet, Method::GET, "/account/transfers?chainId=10", None)
        .await;
    assert_eq!(elsewhere["transfers"], json!([]));
    let (status, _) = api
        .ask(
            &wallet,
            Method::GET,
            "/account/transfers?before=nonsense",
            None,
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

/// What the contract that asks many others at once would answer.
fn together(answers: &[Option<Vec<u8>>]) -> Value {
    let found = answers.iter().map(|answer| Multicall3::Outcome {
        success: answer.is_some(),
        returnData: answer.clone().unwrap_or_default().into(),
    });
    let data = Multicall3::aggregate3Call::abi_encode_returns(&found.collect());
    json!({ "result": Bytes::from(data) })
}

fn encode(amount: U256) -> Vec<u8> {
    Erc20::balanceOfCall::abi_encode_returns(&amount)
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn approvals_are_checked_with_the_contract(pool: PgPool) {
    let (node, address) = FakeNode::start(1).await;
    let api = Api::with(pool.clone(), on_node(&address, &[1]), |_| None).await;
    let wallet = api.connected(1).await;
    for (spender, age) in [(1, 3), (2, 2), (3, 1)] {
        sqlx::query(
            "INSERT INTO token_approvals (account, chain_id, token, spender, block_number, approved_at)
             VALUES ($1, 1, $2, $3, 5, now() - make_interval(days => $4))",
        )
        .bind(wallet.address.as_slice())
        .bind(USDC.as_slice())
        .bind(Address::repeat_byte(spender).as_slice())
        .bind(age)
        .execute(&pool)
        .await
        .unwrap();
    }
    // The newest is unlimited, the second is used up, and 5 are left of the oldest.
    node.answer(
        "eth_call",
        together(&[U256::MAX, U256::ZERO, U256::from(5)].map(|amount| Some(encode(amount)))),
    );

    let (status, body) = api
        .ask(&wallet, Method::GET, "/account/approvals", None)
        .await;

    assert_eq!(status, StatusCode::OK);
    let found: Vec<_> = body["approvals"]
        .as_array()
        .unwrap()
        .iter()
        .map(|one| {
            (
                one["spender"].as_str().unwrap(),
                one["amount"].as_str().unwrap().len(),
                &one["isUnlimited"],
            )
        })
        .collect();
    let spender = |byte| Address::repeat_byte(byte).to_checksum(None);
    assert_eq!(
        found,
        [
            (spender(3).as_str(), 78, &json!(true)),
            (spender(1).as_str(), 1, &json!(false))
        ]
    );
    assert_eq!(body["unreachable"], json!([]));

    node.answer("eth_call", json!({ "error": { "code": -1 } }));
    let (_, body) = api
        .ask(&wallet, Method::GET, "/account/approvals", None)
        .await;
    assert_eq!(
        (&body["approvals"], &body["unreachable"]),
        (&json!([]), &json!([1]))
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn a_portfolio_adds_up_and_says_if_something_is_missing(pool: PgPool) {
    let (node, address) = FakeNode::start(1).await;
    let api = Api::with(pool, on_node(&address, &[1]), |_| None).await;
    let wallet = api.connected(1).await;
    let ether = U256::from(10).pow(U256::from(18));
    let count = api.app.places[0].network.tokens.len();

    // Prices first: ETH costs 2000 dollars, USDC one, and the other feeds do not answer.
    let now = time::OffsetDateTime::now_utc().unix_timestamp();
    let price = |price: i64| {
        let (zero, at) = (U80::ZERO, U256::try_from(now).unwrap());
        let round = PriceFeed::latestRoundDataReturn {
            roundId: zero,
            answer: I256::try_from(price * 100_000_000).unwrap(),
            startedAt: at,
            updatedAt: at,
            answeredInRound: zero,
        };
        Some(PriceFeed::latestRoundDataCall::abi_encode_returns(&round))
    };
    let mut feeds = vec![None; 12];
    (feeds[0], feeds[4]) = (price(2000), price(1));
    node.answer("eth_call", together(&feeds));
    let (status, prices) = api.get("/prices").await;
    assert_eq!(status, StatusCode::OK);
    // ETH, WETH and USDC.
    assert_eq!(prices["prices"].as_array().unwrap().len(), 3);

    // One and a half ETH, and 12.34 USDC.
    let mut owned = vec![Some(encode(U256::ZERO)); count + 1];
    owned[0] = Some(encode(ether * U256::from(3) / U256::from(2)));
    owned[1] = Some(encode(U256::from(12_340_000)));
    node.answer("eth_call", together(&owned));
    let (_, body) = api
        .ask(&wallet, Method::GET, "/account/portfolio", None)
        .await;
    assert_eq!(
        (&body["totalUsd"], &body["isComplete"]),
        (&json!("3012.34"), &json!(true))
    );
    let values: Vec<_> = body["holdings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|one| &one["usd"])
        .collect();
    assert_eq!(values, ["3000.00", "12.34"]);

    // Something without a known price is shown, but not counted.
    owned[8] = Some(encode(ether));
    node.answer("eth_call", together(&owned));
    let (_, body) = api
        .ask(&wallet, Method::GET, "/account/portfolio", None)
        .await;
    assert_eq!(
        (&body["totalUsd"], &body["isComplete"]),
        (&json!("3012.34"), &json!(false))
    );
    assert_eq!(
        (&body["holdings"][2]["symbol"], &body["holdings"][2]["usd"]),
        (&json!("UNI"), &Value::Null)
    );

    node.answer("eth_call", json!({ "error": { "code": -1 } }));
    let (_, body) = api
        .ask(&wallet, Method::GET, "/account/portfolio", None)
        .await;
    assert_eq!(
        (&body["holdings"], &body["unreachable"], &body["isComplete"]),
        (&json!([]), &json!([1]), &json!(false))
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn transactions_wait_for_the_indexer(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let wallet = api.connected(1).await;
    let hash = |number: u8| format!("0x{}", hex::encode([number; 32]));
    let follow = async |chain_id: i64, hash: String| {
        let body = json!({ "chainId": chain_id, "hash": hash });
        api.ask(&wallet, Method::POST, "/account/transactions", Some(body))
            .await
            .0
    };

    assert_eq!(follow(1, hash(1)).await, StatusCode::NO_CONTENT);
    // Once more, because the wallet did not hear the answer.
    assert_eq!(follow(1, hash(1)).await, StatusCode::NO_CONTENT);
    assert_eq!(follow(5, hash(2)).await, StatusCode::NOT_FOUND);
    assert_eq!(follow(1, "0x12".to_owned()).await, StatusCode::BAD_REQUEST);
    assert_eq!(api.app.cache.waiting(1).await.unwrap().len(), 1);

    for number in 2..=60 {
        follow(1, hash(number)).await;
    }
    let waiting: i64 = sqlx::query_scalar("SELECT count(*) FROM transactions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(waiting, 50);
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn the_choice_of_notifications_is_kept(pool: PgPool) {
    let api = Api::start(pool).await;
    let wallet = api.connected(1).await;
    let path = "/account/notifications";
    let (_, body) = api.ask(&wallet, Method::GET, path, None).await;
    assert_eq!(
        body,
        json!({ "incoming": true, "finished": true, "approvals": true })
    );

    let wanted = json!({ "incoming": true, "finished": false, "approvals": false });
    let (status, _) = api
        .ask(&wallet, Method::PUT, path, Some(wanted.clone()))
        .await;

    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(api.ask(&wallet, Method::GET, path, None).await.1, wanted);
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn whoever_signs_in_only_for_settings_is_not_followed(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    let mut wallet = Wallet::new(1);
    api.sign_in(&mut wallet, Purpose::Metadata).await;

    let (status, _) = api
        .ask(&wallet, Method::GET, "/account/transfers", None)
        .await;

    assert_eq!(status, StatusCode::NOT_FOUND);
    let followed: i64 = sqlx::query_scalar("SELECT count(*) FROM accounts")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(followed, 0);
}

#[test]
fn news_say_what_to_look_at_and_not_what_it_is() {
    let message = LiveMessage::Transfers {
        chain_id: 1,
        notify: true,
    };

    assert_eq!(
        serde_json::to_value(message).unwrap(),
        json!({ "kind": "transfers", "chainId": 1, "notify": true })
    );
}
