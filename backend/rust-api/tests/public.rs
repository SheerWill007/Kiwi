//! What anybody may ask, without signing in.

#![allow(clippy::unwrap_used, reason = "a failed unwrap is a failed test")]

mod support;

use axum::http::StatusCode;
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{Api, FakeNode, on_node};

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn health_reports_status_and_version(pool: PgPool) {
    let (status, body) = Api::start(pool).await.get("/health").await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") })
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn a_network_says_how_current_it_is(pool: PgPool) {
    let networks = on_node("http://127.0.0.1:9/", &[1, 10]);
    let api = Api::with(pool.clone(), networks, |_| None).await;
    sqlx::query("UPDATE networks SET indexed_block = 5, indexed_at = 'epoch', complete_since = 'epoch' WHERE chain_id = 10")
        .execute(&pool)
        .await
        .unwrap();

    let (_, body) = api.get("/networks").await;

    let time = "1970-01-01T00:00:00Z";
    assert_eq!(
        body["networks"],
        json!([
            { "chainId": 1, "indexedAt": null, "completeSince": null },
            { "chainId": 10, "indexedAt": time, "completeSince": time },
        ])
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn tokens_are_found_by_name_and_verified_ones_come_first(pool: PgPool) {
    let api = Api::start(pool.clone()).await;
    sqlx::query(
        "INSERT INTO tokens (chain_id, address, symbol, name, decimals, is_verified, list)
         SELECT 1, decode(lpad(to_hex(n), 40, '0'), 'hex'), symbol, name, 18, false, 'A list'
         FROM (VALUES (1, 'USDCAT', 'Cat of the dollar'), (2, '100%', 'Hundred percent'), (3, 'A_B', 'Underscore'))
              AS t (n, symbol, name)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let find = async |chain_id: i64, text: &str| {
        let (status, body) = api
            .get(&format!("/tokens?chainId={chain_id}&text={text}"))
            .await;
        let symbols = body["tokens"].as_array().map(|tokens| {
            tokens
                .iter()
                .map(|token| token["symbol"].as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        });
        (status, symbols.unwrap_or_default())
    };

    let nothing: [String; 0] = [];

    assert_eq!(find(1, "usdc").await.1, ["USDC", "USDCAT"]);
    assert_eq!(find(1, "dollar").await.1, ["USDCAT"]);
    assert_eq!(find(10, "usdcat").await.1, nothing);
    // These would find everything if they kept their meaning.
    assert_eq!(find(1, "0%25").await.1, nothing);
    assert_eq!(find(1, "100%25").await.1, ["100%"]);
    assert_eq!(find(1, "a_").await.1, ["A_B"]);
    assert_eq!(find(1, "__").await.1, nothing);
    for wrong in ["a", "", "%20%20a%20", &"a".repeat(41)] {
        assert_eq!(find(1, wrong).await.0, StatusCode::BAD_REQUEST, "{wrong}");
    }
    let (_, body) = api.get("/tokens?chainId=1&text=usdcat").await;
    assert_eq!(
        (&body["tokens"][0]["isVerified"], &body["tokens"][0]["list"]),
        (&json!(false), &json!("A list"))
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
#[ignore = "asks the nodes of other people"]
async fn everything_on_the_list_has_a_price_right_now(pool: PgPool) {
    let api = Api::start(pool).await;

    let (status, body) = api.get("/prices").await;

    assert_eq!(status, StatusCode::OK);
    let priced: Vec<_> = body["prices"]
        .as_array()
        .unwrap()
        .iter()
        .map(|price| (price["chainId"].as_i64(), price["token"].as_str()))
        .collect();
    for network in common::networks::known() {
        let id = Some(network.chain_id);
        assert_eq!(priced.contains(&(id, None)), !network.is_test, "{id:?}");
        for token in &network.tokens {
            let address = token.address.to_checksum(None);
            let has_price = priced.contains(&(id, Some(address.as_str())));
            assert_eq!(has_price, !network.is_test, "{} on {id:?}", token.symbol);
        }
    }
}

fn question(method: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": [] })
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn questions_to_nodes_are_forwarded_only_if_the_operator_wants_it(pool: PgPool) {
    let api = Api::start(pool).await;

    assert_eq!(
        api.post("/rpc/1", question("eth_blockNumber")).await.0,
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn only_questions_of_the_wallet_are_forwarded(pool: PgPool) {
    let (node, address) = FakeNode::start(1).await;
    let on = |name: &str| (name == "KIWI_RPC_PROXY").then(|| "on".to_owned());
    let api = Api::with(pool, on_node(&address, &[1]), on).await;
    node.answer("eth_blockNumber", json!({ "result": "0x10" }));
    node.answer(
        "eth_call",
        json!({ "error": { "code": 3, "message": "execution reverted", "data": "0x01" } }),
    );

    // Many ask for the latest block, and the node hears it once.
    for _ in 0..3 {
        let (status, body) = api.post("/rpc/1", question("eth_blockNumber")).await;
        assert_eq!(
            (status, body),
            (
                StatusCode::OK,
                json!({ "jsonrpc": "2.0", "id": 7, "result": "0x10" })
            )
        );
    }
    assert_eq!(node.asked("eth_blockNumber"), 1);

    // The wallet has to know why a node says no.
    let (_, body) = api.post("/rpc/1", question("eth_call")).await;
    assert_eq!(
        body["error"],
        json!({ "code": 3, "message": "execution reverted", "data": "0x01" })
    );

    // The server knows its networks itself.
    let (_, body) = api.post("/rpc/1", question("eth_chainId")).await;
    assert_eq!(body["result"], "0x1");
    for method in [
        "admin_nodeInfo",
        "debug_traceTransaction",
        "eth_accounts",
        "eth_sign",
        "eth_getLogs",
        "",
    ] {
        assert_eq!(
            api.post("/rpc/1", question(method)).await.0,
            StatusCode::BAD_REQUEST,
            "{method}"
        );
        assert_eq!(node.asked(method), 0);
    }
    assert_eq!(
        api.post("/rpc/5", question("eth_blockNumber")).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        api.post("/rpc/1", json!([question("eth_blockNumber")]))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn without_a_node_there_is_an_honest_answer(pool: PgPool) {
    let on = |name: &str| (name == "KIWI_RPC_PROXY").then(|| "on".to_owned());
    let api = Api::with(pool, on_node("http://127.0.0.1:9/", &[1]), on).await;

    for (status, body) in [
        api.get("/prices").await,
        api.post("/rpc/1", question("eth_blockNumber")).await,
    ] {
        assert_eq!(
            (status, &body["code"]),
            (StatusCode::SERVICE_UNAVAILABLE, &json!("unavailable"))
        );
    }
}
