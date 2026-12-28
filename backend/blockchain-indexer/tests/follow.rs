//! The indexer on a real node: real blocks, real payments, tokens that lie, and a network that changes its mind.
//! It needs Foundry (<https://getfoundry.sh>), and a database and Redis from `scripts/services.ts`.

#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "a failed unwrap is a failed test"
)]

use std::{
    env,
    net::TcpListener,
    path::PathBuf,
    process::{Child, Command, Stdio},
    time::Duration,
};

use alloy_primitives::{Address, B256, U64, U256, address, keccak256};
use alloy_sol_types::{SolCall, SolEvent, sol};
use blockchain_indexer::Follower;
use common::{
    cache::{Cache, News},
    contracts::{Erc20, MULTICALL},
    database::{self, to_decimal},
    networks::{Network, Token},
};
use futures_util::StreamExt;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// Emits any event that a test asks for, so it can say what a real token says, and what a fake one says.
const TOKEN: Address = address!("00000000000000000000000000000000000070cE");
const TOKEN_CODE: &str = "0x606035600052604035602035600035602060 00a300";
/// The first two have money, and the node signs for them.
const RICH: Address = address!("f39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
const ALICE: Address = address!("70997970C51812dc3A010C7d01b50e0d17dc79C8");
const BOB: Address = address!("00000000000000000000000000000000000b0b01");
const ETHER: u128 = 1_000_000_000_000_000_000;

sol! {
    interface Payer {
        struct Call3Value {
            address target;
            bool allowFailure;
            uint256 value;
            bytes callData;
        }
        function aggregate3Value(Call3Value[] calldata calls) external payable;
    }
}

struct Node {
    process: Child,
    url: String,
}

impl Drop for Node {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

impl Node {
    async fn start(rules: &str) -> Self {
        let home = env::home_dir()
            .unwrap_or_default()
            .join(".foundry/bin")
            .join(if cfg!(windows) { "anvil.exe" } else { "anvil" });
        let program = if home.exists() {
            home
        } else {
            PathBuf::from("anvil")
        };
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let process = Command::new(program)
            .args([
                "--port",
                &port.to_string(),
                "--chain-id",
                "1",
                "--no-mining",
                "--silent",
                "--hardfork",
                rules,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("anvil is missing. Install Foundry");
        let node = Self {
            process,
            url: format!("http://127.0.0.1:{port}/"),
        };
        for _ in 0..200 {
            if reqwest::Client::new()
                .post(&node.url)
                .body("{}")
                .send()
                .await
                .is_ok()
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let multicall = include_str!("multicall3.txt").trim();
        node.ask::<Value>("anvil_setCode", json!([MULTICALL, multicall]))
            .await;
        node.ask::<Value>("anvil_setCode", json!([TOKEN, TOKEN_CODE.replace(' ', "")]))
            .await;
        node
    }

    async fn ask<T: DeserializeOwned>(&self, method: &str, params: Value) -> T {
        let question = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        let answer = reqwest::Client::new()
            .post(&self.url)
            .json(&question)
            .send()
            .await
            .unwrap();
        let mut answer: Value = answer.json().await.unwrap();
        assert!(answer["error"].is_null(), "{method}: {answer}");
        serde_json::from_value(answer["result"].take()).unwrap()
    }

    async fn mine(&self, blocks: u64) -> u64 {
        self.ask::<Value>("anvil_mine", json!([format!("{blocks:#x}")]))
            .await;
        self.ask::<U64>("eth_blockNumber", json!([])).await.to()
    }

    /// Sends the currency of the network. It waits for the next block.
    async fn pay(&self, from: Address, to: Address, amount: u128) -> B256 {
        self.ask(
            "eth_sendTransaction",
            json!([{ "from": from, "to": to, "value": format!("{amount:#x}") }]),
        )
        .await
    }

    /// Lets the token say something.
    async fn say(&self, kind: B256, from: Address, to: Address, amount: u64) -> B256 {
        let words = [
            kind,
            from.into_word(),
            to.into_word(),
            B256::from(U256::from(amount)),
        ];
        let data = alloy_primitives::hex::encode_prefixed(words.concat());
        self.ask(
            "eth_sendTransaction",
            json!([{ "from": RICH, "to": TOKEN, "data": data }]),
        )
        .await
    }

    async fn transfer(&self, from: Address, to: Address, amount: u64) -> B256 {
        self.say(Erc20::Transfer::SIGNATURE_HASH, from, to, amount)
            .await
    }
}

struct Test {
    pool: PgPool,
    cache: Cache,
    node: Node,
    follower: Follower,
}

/// A payment as the database knows it: who, block, transaction, token, from, to, amount.
type Row = (
    Address,
    i64,
    Option<B256>,
    bool,
    Option<Address>,
    Option<Address>,
    String,
);

impl Test {
    async fn start(pool: PgPool, rules: &str) -> Self {
        let node = Node::start(rules).await;
        let network = Network {
            chain_id: 1,
            name: "Test".to_owned(),
            symbol: "ETH".to_owned(),
            servers: vec![node.url.clone()],
            is_test: false,
            tokens: vec![Token {
                address: TOKEN,
                symbol: "TOK".to_owned(),
                name: "Token".to_owned(),
                decimals: 0,
            }],
        };
        database::fill_in(&pool, std::slice::from_ref(&network))
            .await
            .unwrap();
        let url = env::var("REDIS_URL").expect("REDIS_URL is not set. Use scripts/services.ts");
        let cache = Cache::open(&url, &Uuid::now_v7().to_string())
            .await
            .unwrap();
        let follower = Follower::new(pool.clone(), cache.clone(), network)
            .unwrap()
            .without_delay();
        Self {
            pool,
            cache,
            node,
            follower,
        }
    }

    /// Connects an account at the time of the latest block. On a node like this one, time runs faster than outside.
    async fn connect(&self, account: Address) {
        let latest: Value = self
            .node
            .ask("eth_getBlockByNumber", json!(["latest", false]))
            .await;
        let now: U64 = serde_json::from_value(latest["timestamp"].clone()).unwrap();
        let id = Uuid::now_v7();
        sqlx::query("INSERT INTO users (id, address) VALUES ($1, $2)")
            .bind(id)
            .bind(account.as_slice())
            .execute(&self.pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO accounts (address, user_id, followed_since) VALUES ($1, $2, to_timestamp($3))",
        )
        .bind(account.as_slice())
        .bind(id)
        .bind(i64::try_from(now.to::<u64>()).unwrap())
        .execute(&self.pool)
        .await
        .unwrap();
    }

    async fn round(&self) {
        self.follower.round().await.unwrap();
    }

    async fn payments(&self) -> Vec<Row> {
        type Raw = (
            Vec<u8>,
            i64,
            Option<Vec<u8>>,
            Option<Vec<u8>>,
            Option<Vec<u8>>,
            Option<Vec<u8>>,
            String,
        );
        let rows: Vec<Raw> = sqlx::query_as(
            "SELECT account, block_number, transaction_hash, token, sender, recipient, amount::text
             FROM token_transfers ORDER BY block_number, abs(position), account",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap();
        let address = |bytes: &Vec<u8>| Address::from_slice(bytes);
        rows.iter()
            .map(|(account, block, hash, token, sender, recipient, amount)| {
                let hash = hash.as_ref().map(|hash| B256::from_slice(hash));
                let (sender, recipient) = (
                    sender.as_ref().map(address),
                    recipient.as_ref().map(address),
                );
                (
                    address(account),
                    *block,
                    hash,
                    token.is_some(),
                    sender,
                    recipient,
                    amount.clone(),
                )
            })
            .collect()
    }

    async fn count(&self, table: &str) -> i64 {
        let query = sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}"));
        sqlx::query_scalar(query)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn finds_payments_of_both_kinds_and_tells_the_wallets(pool: PgPool) {
    let test = Test::start(pool, "osaka").await;
    let node = &test.node;
    // Long before anybody connects.
    node.transfer(RICH, BOB, 1).await;
    node.pay(RICH, BOB, 1).await;
    node.mine(200).await;
    test.connect(ALICE).await;
    test.connect(BOB).await;
    test.round().await;
    assert_eq!(test.payments().await, []);
    let mut news = std::pin::pin!(test.cache.listen().await.unwrap());

    let first = node.transfer(RICH, ALICE, 50).await;
    let block_one = i64::try_from(node.mine(1).await).unwrap();
    let second = node.transfer(ALICE, BOB, 20).await;
    let third = node.pay(ALICE, BOB, ETHER).await;
    let block_two = i64::try_from(node.mine(1).await).unwrap();
    node.mine(3).await;
    test.round().await;

    let one = ETHER.to_string();
    let mut wanted = vec![
        (
            ALICE,
            block_one,
            Some(first),
            true,
            Some(RICH),
            Some(ALICE),
            "50".to_owned(),
        ),
        (
            BOB,
            block_two,
            Some(second),
            true,
            Some(ALICE),
            Some(BOB),
            "20".to_owned(),
        ),
        (
            ALICE,
            block_two,
            Some(second),
            true,
            Some(ALICE),
            Some(BOB),
            "20".to_owned(),
        ),
        (
            BOB,
            block_two,
            Some(third),
            false,
            Some(ALICE),
            Some(BOB),
            one.clone(),
        ),
        (
            ALICE,
            block_two,
            Some(third),
            false,
            Some(ALICE),
            Some(BOB),
            one,
        ),
    ];
    let mut found = test.payments().await;
    found.sort();
    wanted.sort();
    assert_eq!(found, wanted);
    let mut told = Vec::new();
    while let Ok(Some((account, News::Transfers { chain_id: 1 }))) =
        tokio::time::timeout(Duration::from_millis(300), news.next()).await
    {
        told.push(account);
    }
    told.sort();
    told.dedup();
    assert_eq!(told, [BOB, ALICE]);

    // Looking again changes nothing, and tells nobody.
    test.round().await;
    assert_eq!(test.payments().await.len(), 5);
    assert!(
        tokio::time::timeout(Duration::from_millis(300), news.next())
            .await
            .is_err()
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn counts_from_the_moment_of_connecting(pool: PgPool) {
    let test = Test::start(pool, "osaka").await;
    test.node.pay(RICH, BOB, 1).await;
    test.node.mine(5).await;
    test.connect(BOB).await;
    test.node.mine(3).await;

    // The indexer looks at the account for the first time long after this.
    let first = test.node.pay(RICH, BOB, 2).await;
    test.node.mine(40).await;
    let second = test.node.pay(RICH, BOB, 3).await;
    test.node.mine(7).await;
    test.round().await;

    let found: Vec<_> = test
        .payments()
        .await
        .into_iter()
        .map(|row| (row.2, row.6))
        .collect();
    assert_eq!(
        found,
        [
            (Some(first), "2".to_owned()),
            (Some(second), "3".to_owned())
        ]
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn a_payment_disappears_if_the_network_changes_its_mind(pool: PgPool) {
    let test = Test::start(pool, "osaka").await;
    test.connect(BOB).await;
    test.node.mine(5).await;
    test.round().await;
    test.node.transfer(RICH, BOB, 5).await;
    let stays = test.node.transfer(RICH, BOB, 6).await;
    test.node.mine(3).await;
    test.round().await;
    assert_eq!(test.payments().await.len(), 2);

    // The last blocks are made again, and only one of the two is in them.
    test.node.ask::<Value>("anvil_rollback", json!([3])).await;
    test.node
        .ask::<Value>("anvil_dropAllTransactions", json!([]))
        .await;
    let again = test.node.transfer(RICH, BOB, 6).await;
    test.node.mine(4).await;
    test.round().await;

    let found: Vec<_> = test
        .payments()
        .await
        .into_iter()
        .map(|row| (row.2, row.6))
        .collect();
    assert_eq!(found, [(Some(again), "6".to_owned())]);
    assert_ne!(stays, again);
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn a_token_cannot_put_an_empty_payment_into_the_history(pool: PgPool) {
    let test = Test::start(pool, "osaka").await;
    test.connect(ALICE).await;
    test.round().await;
    let scammer = Address::repeat_byte(0x66);
    // "You sent nothing to this address", so that it gets copied for the next payment.
    test.node.transfer(ALICE, scammer, 0).await;
    // Something that only looks like the event.
    test.node
        .say(keccak256("Transfer(address,address)"), scammer, ALICE, 5)
        .await;
    test.node.mine(2).await;

    test.round().await;

    assert_eq!(test.payments().await, []);
}

/// What a contract pays has no transaction of its own to the account.
async fn pay_by_contract(node: &Node, to: Address, amount: u128) -> B256 {
    let value = U256::from(amount);
    let calls = vec![Payer::Call3Value {
        target: to,
        allowFailure: false,
        value,
        callData: alloy_primitives::Bytes::default(),
    }];
    let data =
        alloy_primitives::hex::encode_prefixed(Payer::aggregate3ValueCall { calls }.abi_encode());
    let request =
        json!([{ "from": RICH, "to": MULTICALL, "value": format!("{amount:#x}"), "data": data }]);
    node.ask("eth_sendTransaction", request).await
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn finds_money_that_a_contract_pays(pool: PgPool) {
    let test = Test::start(pool, "osaka").await;
    test.connect(BOB).await;
    test.node.mine(3).await;
    test.round().await;

    pay_by_contract(&test.node, BOB, 7).await;
    let direct = test.node.pay(RICH, BOB, 5).await;
    let block = i64::try_from(test.node.mine(1).await).unwrap();
    test.node.mine(20).await;
    test.round().await;

    let mut found = test.payments().await;
    found.sort_by_key(|row| row.6.clone());
    assert_eq!(
        found,
        [
            (
                BOB,
                block,
                Some(direct),
                false,
                Some(RICH),
                Some(BOB),
                "5".to_owned()
            ),
            // Nobody says which transaction this was, so neither does Kiwi.
            (BOB, block, None, false, None, Some(BOB), "7".to_owned()),
        ]
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn uses_the_events_of_the_network_where_there_are_some(pool: PgPool) {
    let test = Test::start(pool, "amsterdam").await;
    test.connect(BOB).await;
    test.node.mine(3).await;
    test.round().await;

    let by_contract = pay_by_contract(&test.node, BOB, 7).await;
    let direct = test.node.pay(RICH, BOB, 5).await;
    test.node.mine(4).await;
    test.round().await;
    test.round().await;

    // Each of them once, and here the network does say which transaction it was.
    let mut found: Vec<_> = test
        .payments()
        .await
        .into_iter()
        .map(|row| (row.6, row.2, row.3))
        .collect();
    found.sort();
    assert_eq!(
        found,
        [
            ("5".to_owned(), Some(direct), false),
            ("7".to_owned(), Some(by_contract), false)
        ]
    );
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn a_failed_transaction_is_no_payment(pool: PgPool) {
    let test = Test::start(pool, "osaka").await;
    test.connect(ALICE).await;
    test.round().await;
    // This one always refuses: PUSH0 PUSH0 REVERT
    let stubborn = Address::repeat_byte(0x55);
    test.node
        .ask::<Value>("anvil_setCode", json!([stubborn, "0x5f5ffd"]))
        .await;
    let request = json!([{ "from": ALICE, "to": stubborn, "value": "0x5", "gas": "0x186a0" }]);
    let hash: B256 = test.node.ask("eth_sendTransaction", request).await;
    test.node.mine(2).await;
    let receipt: Value = test
        .node
        .ask("eth_getTransactionReceipt", json!([hash]))
        .await;
    assert_eq!(receipt["status"], "0x0");

    test.round().await;

    assert_eq!(test.payments().await, []);
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn remembers_who_may_spend_a_token_until_it_is_taken_back(pool: PgPool) {
    let test = Test::start(pool, "osaka").await;
    test.connect(ALICE).await;
    let (approval, spender) = (Erc20::Approval::SIGNATURE_HASH, Address::repeat_byte(0x77));
    test.node.say(approval, ALICE, spender, 100).await;
    test.node.say(approval, BOB, spender, 100).await;
    test.node.mine(1).await;
    test.round().await;
    assert_eq!(test.count("token_approvals").await, 1);

    test.node.say(approval, ALICE, spender, 0).await;
    test.node.mine(1).await;
    test.round().await;
    // The first event is still among the last blocks, and is read again.
    test.round().await;

    assert_eq!(test.count("token_approvals").await, 0);

    // Given again. The older events are read once more, and must neither change that nor sound like news.
    test.node.say(approval, ALICE, spender, 50).await;
    test.node.mine(1).await;
    test.round().await;
    let mut news = std::pin::pin!(test.cache.listen().await.unwrap());
    test.round().await;
    assert_eq!(test.count("token_approvals").await, 1);
    let announced = tokio::time::timeout(Duration::from_millis(300), news.next()).await;
    assert!(announced.is_err());
}

async fn wait_for(test: &Test, hash: B256) {
    sqlx::query(
        "INSERT INTO transactions (account, chain_id, hash, status) VALUES ($1, 1, $2, 'pending')",
    )
    .bind(ALICE.as_slice())
    .bind(hash.as_slice())
    .execute(&test.pool)
    .await
    .unwrap();
    test.cache.wait_for(1, hash).await.unwrap();
}

async fn statuses(test: &Test) -> Vec<(String, bool)> {
    sqlx::query_as("SELECT status, fee > 0 AND block_number > 0 IS TRUE FROM transactions ORDER BY created_at, hash")
        .fetch_all(&test.pool)
        .await
        .unwrap()
        .into_iter()
        .map(|(status, is_known): (String, Option<bool>)| (status, is_known.unwrap_or(false)))
        .collect()
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn tells_what_became_of_a_transaction(pool: PgPool) {
    let test = Test::start(pool, "osaka").await;
    test.connect(ALICE).await;
    let mut news = std::pin::pin!(test.cache.listen().await.unwrap());
    let hash = test.node.pay(ALICE, BOB, 5).await;
    wait_for(&test, hash).await;

    test.round().await;
    assert_eq!(statuses(&test).await, [("pending".to_owned(), false)]);

    test.node.mine(1).await;
    test.round().await;
    assert_eq!(statuses(&test).await, [("confirmed".to_owned(), true)]);
    assert_eq!(test.cache.waiting(1).await.unwrap(), Vec::<B256>::new());
    let mut told = Vec::new();
    while let Ok(Some(one)) = tokio::time::timeout(Duration::from_millis(300), news.next()).await {
        told.push(one);
    }
    assert!(told.contains(&(ALICE, News::Transaction { chain_id: 1, hash })));

    // One that nobody has ever seen is given up after some hours.
    wait_for(&test, B256::repeat_byte(1)).await;
    test.round().await;
    assert_eq!(statuses(&test).await[1].0, "pending");
    sqlx::query(
        "UPDATE transactions SET created_at = now() - interval '7 hours' WHERE status = 'pending'",
    )
    .execute(&test.pool)
    .await
    .unwrap();
    test.round().await;
    let mut all: Vec<_> = statuses(&test)
        .await
        .into_iter()
        .map(|(status, _)| status)
        .collect();
    all.sort();
    assert_eq!(all, ["confirmed", "dropped"]);
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn admits_what_it_has_missed(pool: PgPool) {
    let test = Test::start(pool, "osaka").await;
    test.connect(BOB).await;
    test.node.mine(5).await;
    test.round().await;
    let complete = async || {
        sqlx::query_scalar::<_, time::OffsetDateTime>(
            "SELECT complete_since FROM networks WHERE chain_id = 1",
        )
        .fetch_one(&test.pool)
        .await
        .unwrap()
    };
    let first = complete().await;

    // A short break loses nothing.
    test.node.transfer(RICH, BOB, 5).await;
    test.node.mine(3000).await;
    test.round().await;
    assert_eq!((test.payments().await.len(), complete().await), (1, first));

    // A very long one does, and the date says so.
    test.node.transfer(RICH, BOB, 6).await;
    test.node.mine(20_000).await;
    test.round().await;
    assert_eq!(test.payments().await.len(), 1);
    assert!(complete().await > first);
}

#[sqlx::test(migrator = "common::database::MIGRATIONS")]
async fn whoever_leaves_during_a_round_leaves_nothing_behind(pool: PgPool) {
    let test = Test::start(pool, "osaka").await;
    test.connect(BOB).await;
    test.round().await;
    test.node.transfer(RICH, BOB, 5).await;
    test.node.mine(1).await;
    test.round().await;
    assert_eq!(
        (
            test.payments().await.len(),
            test.count("native_balances").await
        ),
        (1, 1)
    );

    sqlx::query("DELETE FROM users")
        .execute(&test.pool)
        .await
        .unwrap();
    test.round().await;

    assert_eq!(
        (
            test.payments().await.len(),
            test.count("native_balances").await
        ),
        (0, 0)
    );
    assert_eq!(to_decimal(U256::ZERO).to_string(), "0");
}
