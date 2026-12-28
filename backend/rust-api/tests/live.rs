//! News for open wallets, through a real connection.

#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "a failed unwrap is a failed test"
)]

mod support;

use std::{net::SocketAddr, time::Duration};

use alloy_primitives::B256;
use common::cache::News;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use sqlx::PgPool;
use support::Api;
use tokio::{net::TcpListener, net::TcpStream, time::timeout};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message};

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// Starts everything that runs beside the requests, and returns the address of the live updates.
async fn serve(api: &Api) -> String {
    rust_api::start(&api.app);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let service = api
        .router
        .clone()
        .into_make_service_with_connect_info::<SocketAddr>();
    tokio::spawn(async move { axum::serve(listener, service).await });
    // Until the connection to Redis is there.
    tokio::time::sleep(Duration::from_millis(300)).await;
    format!("ws://{address}/api/v1/live")
}

async fn open(address: &str, first: Value) -> Socket {
    let (mut socket, _) = connect_async(address).await.unwrap();
    socket.send(Message::text(first.to_string())).await.unwrap();
    socket
}

/// The next message, or nothing if the server has closed the connection.
async fn next(socket: &mut Socket) -> Option<Value> {
    loop {
        match timeout(Duration::from_secs(5), socket.next())
            .await
            .expect("nothing arrived")?
            .ok()?
        {
            Message::Text(text) => return Some(serde_json::from_str(&text).unwrap()),
            Message::Close(_) => return None,
            _ => {}
        }
    }
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn news_reach_the_right_wallet(pool: PgPool) {
    let api = Api::with(pool, common::networks::known(), |name| {
        (name == "KIWI_TOKEN_LISTS").then(|| "none".to_owned())
    })
    .await;
    let (one, two) = (api.connected(1).await, api.connected(2).await);
    let quiet = json!({ "incoming": false, "finished": true, "approvals": true });
    api.ask(
        &two,
        axum::http::Method::PUT,
        "/account/notifications",
        Some(quiet),
    )
    .await;
    let address = serve(&api).await;
    let mut first = open(&address, json!({ "token": one.token })).await;
    let mut second = open(&address, json!({ "token": two.token })).await;
    assert_eq!(next(&mut first).await, Some(json!({ "kind": "ready" })));
    assert_eq!(next(&mut second).await, Some(json!({ "kind": "ready" })));

    let hash = B256::repeat_byte(1);
    api.app
        .cache
        .announce(one.address, News::Transfers { chain_id: 1 })
        .await
        .unwrap();
    api.app
        .cache
        .announce(two.address, News::Transfers { chain_id: 10 })
        .await
        .unwrap();
    api.app
        .cache
        .announce(one.address, News::Transaction { chain_id: 1, hash })
        .await
        .unwrap();

    assert_eq!(
        next(&mut first).await,
        Some(json!({ "kind": "transfers", "chainId": 1, "notify": true }))
    );
    let transaction =
        json!({ "kind": "transaction", "chainId": 1, "hash": hash.to_string(), "notify": true });
    assert_eq!(next(&mut first).await, Some(transaction));
    // The second one does not want to be told about payments.
    assert_eq!(
        next(&mut second).await,
        Some(json!({ "kind": "transfers", "chainId": 10, "notify": false }))
    );

    // Until they change their mind, which counts at once.
    let all = json!({ "incoming": true, "finished": true, "approvals": true });
    api.ask(
        &two,
        axum::http::Method::PUT,
        "/account/notifications",
        Some(all),
    )
    .await;
    api.app
        .cache
        .announce(two.address, News::Transfers { chain_id: 10 })
        .await
        .unwrap();
    assert_eq!(
        next(&mut second).await,
        Some(json!({ "kind": "transfers", "chainId": 10, "notify": true }))
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn without_a_session_the_connection_ends(pool: PgPool) {
    let api = Api::start(pool).await;
    let address = serve(&api).await;

    for first in [
        json!({ "token": "kiwi_0000" }),
        json!({}),
        json!("token"),
        json!({ "token": "x".repeat(5000) }),
    ] {
        let mut socket = open(&address, first.clone()).await;

        assert_eq!(next(&mut socket).await, None, "{first}");
    }
}
