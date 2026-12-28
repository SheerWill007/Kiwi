//! A running API with a database of its own, and wallets that use it.

#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    clippy::missing_panics_doc,
    reason = "a failed unwrap is a failed test"
)]
#![allow(dead_code, reason = "not every test file uses everything")]

use std::{
    env,
    net::SocketAddr,
    sync::{Arc, Mutex},
};

use alloy_primitives::{Address, B256, U256, eip191_hash_message, hex, keccak256};
use axum::{
    Json, Router,
    body::Body,
    extract::ConnectInfo,
    http::{Method, Request, StatusCode, header},
    routing::post,
};
use common::{cache::Cache, database, networks::Network};
use http_body_util::BodyExt;
use k256::ecdsa::SigningKey;
use rust_api::{App, Challenge, Purpose, config::Config, router};
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::net::TcpListener;
use tower::ServiceExt;
use uuid::Uuid;

pub struct Api {
    pub app: App,
    pub router: Router,
}

/// A wallet with one account. The key is a hash of its number, so every test knows it.
pub struct Wallet {
    key: SigningKey,
    pub address: Address,
    pub token: Option<String>,
}

impl Api {
    pub async fn start(pool: PgPool) -> Self {
        Self::with(pool, common::networks::known(), |_| None).await
    }

    pub async fn with(
        pool: PgPool,
        networks: Vec<Network>,
        read: impl Fn(&str) -> Option<String>,
    ) -> Self {
        database::fill_in(&pool, &networks).await.unwrap();
        let url = env::var("REDIS_URL").expect("REDIS_URL is not set. Use scripts/services.ts");
        let cache = Cache::open(&url, &Uuid::now_v7().to_string())
            .await
            .unwrap();
        let app = App::new(pool, cache, Config::read(read).unwrap(), networks).unwrap();
        Self {
            router: router(app.clone()),
            app,
        }
    }

    /// Sends a request and returns the status and the body.
    pub async fn send(&self, request: Request<Body>) -> (StatusCode, Value) {
        let (status, _, body) = self.send_for_all(request).await;
        (status, body)
    }

    pub async fn send_for_all(
        &self,
        mut request: Request<Body>,
    ) -> (StatusCode, header::HeaderMap, Value) {
        if request
            .extensions()
            .get::<ConnectInfo<SocketAddr>>()
            .is_none()
        {
            request
                .extensions_mut()
                .insert(ConnectInfo(SocketAddr::from(([192, 0, 2, 1], 5000))));
        }
        let response = self.router.clone().oneshot(request).await.unwrap();
        let (parts, body) = response.into_parts();
        let bytes = body.collect().await.unwrap().to_bytes();
        let body = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap()
        };
        (parts.status, parts.headers, body)
    }

    pub async fn get(&self, path: &str) -> (StatusCode, Value) {
        self.send(request(Method::GET, path, None, None)).await
    }

    pub async fn post(&self, path: &str, body: Value) -> (StatusCode, Value) {
        self.send(request(Method::POST, path, None, Some(body)))
            .await
    }

    /// Sends a request with the session of a wallet.
    pub async fn ask(
        &self,
        wallet: &Wallet,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        self.send(request(method, path, wallet.token.as_deref(), body))
            .await
    }

    pub async fn challenge(&self) -> Challenge {
        let (status, body) = self.post("/auth/challenges", Value::Null).await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        serde_json::from_value(body).unwrap()
    }

    /// Signs in as the wallet itself does it.
    pub async fn sign_in(&self, wallet: &mut Wallet, purpose: Purpose) {
        let challenge = self.challenge().await;
        let input = wallet.sign_in(&self.app.config.public_url, purpose, &challenge);
        let (status, body) = self.post("/auth/sessions", input).await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        wallet.token = Some(body["token"].as_str().unwrap().to_owned());
    }

    /// A wallet whose account is connected.
    pub async fn connected(&self, number: u64) -> Wallet {
        let mut wallet = Wallet::new(number);
        self.sign_in(&mut wallet, Purpose::Account).await;
        wallet
    }
}

pub fn request(
    method: Method,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> Request<Body> {
    let mut request = Request::builder()
        .method(method)
        .uri(format!("/api/v1{path}"));
    if let Some(token) = token {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    match body {
        None => request.body(Body::empty()),
        Some(body) => request
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string())),
    }
    .unwrap()
}

impl Wallet {
    pub fn new(number: u64) -> Self {
        let key = SigningKey::from_slice(keccak256(number.to_be_bytes()).as_slice()).unwrap();
        Self {
            address: Address::from_raw_public_key(
                &key.verifying_key().to_sec1_point(false).as_bytes()[1..],
            ),
            key,
            token: None,
        }
    }

    /// Signs a text like `personal_sign`.
    pub fn sign(&self, text: &str) -> String {
        let (signature, recovery) = self
            .key
            .sign_prehash_recoverable(eip191_hash_message(text).as_slice());
        format!(
            "0x{}{:02x}",
            hex::encode(signature.to_bytes()),
            27 + recovery.to_byte()
        )
    }

    pub fn sign_in(&self, server: &reqwest::Url, purpose: Purpose, challenge: &Challenge) -> Value {
        json!({
            "address": self.address.to_checksum(None),
            "nonce": challenge.nonce,
            "purpose": if purpose == Purpose::Account { "account" } else { "metadata" },
            "signature": self.sign(&rust_api::text(server, self.address, purpose, challenge)),
        })
    }
}

/// A node on this computer that knows as much as a test tells it.
#[derive(Clone, Default)]
pub struct FakeNode {
    pub answers: Arc<Mutex<Vec<(String, Value)>>>,
    pub asked: Arc<Mutex<Vec<Value>>>,
}

impl FakeNode {
    pub async fn start(chain_id: i64) -> (Self, String) {
        let node = Self::default();
        node.answer("eth_chainId", json!({ "result": format!("{chain_id:#x}") }));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/a-secret-key", listener.local_addr().unwrap());
        let this = node.clone();
        let app = Router::new().fallback(post(async move |Json(question): Json<Value>| {
            this.asked.lock().unwrap().push(question.clone());
            let answers = this.answers.lock().unwrap();
            let found = answers
                .iter()
                .rev()
                .find(|(method, _)| question["method"] == *method);
            let mut reply = found.map_or_else(
                || json!({ "error": { "code": -32601 } }),
                |(_, reply)| reply.clone(),
            );
            reply["id"] = question["id"].clone();
            Json(reply)
        }));
        tokio::spawn(async move { axum::serve(listener, app).await });
        (node, address)
    }

    /// From now on, this is the answer to every question of that kind.
    pub fn answer(&self, method: &str, reply: Value) {
        self.answers
            .lock()
            .unwrap()
            .push((method.to_owned(), reply));
    }

    pub fn asked(&self, method: &str) -> usize {
        self.asked
            .lock()
            .unwrap()
            .iter()
            .filter(|question| question["method"] == method)
            .count()
    }
}

/// The networks of the wallet, but all of them on the given node.
pub fn on_node(address: &str, chain_ids: &[i64]) -> Vec<Network> {
    let mut networks = common::networks::known();
    networks.retain(|network| chain_ids.contains(&network.chain_id));
    for network in &mut networks {
        network.servers = vec![address.to_owned()];
    }
    networks
}

/// Puts a payment into the database, as the indexer does.
pub async fn pay(
    pool: &PgPool,
    account: Address,
    chain_id: i64,
    block: i64,
    position: i32,
    token: Option<Address>,
) {
    sqlx::query(
        "INSERT INTO token_transfers
             (account, chain_id, block_number, block_time, position, transaction_hash, token, sender, recipient, amount)
         VALUES ($1, $2, $3, to_timestamp($3), $4, $5, $6, $7, $1, $8)",
    )
    .bind(account.as_slice())
    .bind(chain_id)
    .bind(block)
    .bind(position)
    .bind(B256::repeat_byte(7).as_slice())
    .bind(token.map(|token| token.to_vec()))
    .bind(Address::repeat_byte(9).as_slice())
    .bind(database::to_decimal(U256::from(block)))
    .execute(pool)
    .await
    .unwrap();
}
