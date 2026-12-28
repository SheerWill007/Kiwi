//! Payments and approvals that leave a trace: the events of token contracts.

use std::collections::{BTreeMap, HashSet};

use alloy_primitives::{Address, B256, Bytes, U64, U256, address, aliases::U32};
use alloy_sol_types::SolEvent;
use common::{
    contracts::Erc20,
    node::{Node, NodeError},
};
use serde::Deserialize;
use serde_json::json;
use time::OffsetDateTime;

/// Networks with EIP-7708 report payments in their own currency as if it were a token at this address.
pub const NATIVE: Address = address!("fffffffffffffffffffffffffffffffffffffffe");

/// Free nodes accept no more in one question.
const CONTRACTS: usize = 10;
const ACCOUNTS: usize = 100;

/// Money that came to an account or left it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Payment {
    pub account: Address,
    pub block: u64,
    pub time: OffsetDateTime,
    /// The place of the event in the block. Payments without an event have a negative one.
    pub position: i32,
    pub transaction: Option<B256>,
    /// Nothing stands for the currency of the network.
    pub token: Option<Address>,
    pub sender: Option<Address>,
    pub recipient: Option<Address>,
    pub amount: U256,
}

/// Somebody may spend a token of an account from now on, or no longer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Approval {
    pub account: Address,
    pub token: Address,
    pub spender: Address,
    pub block: u64,
    pub time: OffsetDateTime,
    pub is_taken_back: bool,
}

#[derive(Default)]
pub struct Found {
    pub payments: Vec<Payment>,
    pub approvals: Vec<Approval>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Log {
    address: Address,
    topics: Vec<B256>,
    data: Bytes,
    block_number: U64,
    transaction_hash: B256,
    #[serde(rename = "logIndex")]
    position: U32,
    #[serde(default)]
    block_timestamp: Option<U64>,
    #[serde(default)]
    removed: bool,
}

#[derive(Deserialize)]
struct Header {
    timestamp: U64,
}

/// All events between two blocks, including both, that are about these accounts and contracts.
pub async fn find(
    node: &Node,
    accounts: &[Address],
    contracts: &[Address],
    from: u64,
    to: u64,
) -> Result<Found, NodeError> {
    let (transfer, approval) = (
        Erc20::Transfer::SIGNATURE_HASH,
        Erc20::Approval::SIGNATURE_HASH,
    );
    // An event between two accounts of ours is found twice.
    let mut logs = BTreeMap::new();
    for accounts in accounts.chunks(ACCOUNTS) {
        let who: Vec<B256> = accounts.iter().map(Address::into_word).collect();
        for contracts in contracts.chunks(CONTRACTS) {
            for topics in [
                json!([[transfer, approval], who]),
                json!([transfer, null_topic(), who]),
            ] {
                let question = json!([{
                    "fromBlock": format!("{from:#x}"),
                    "toBlock": format!("{to:#x}"),
                    "address": contracts,
                    "topics": topics,
                }]);
                let found: Vec<Log> = node.ask("eth_getLogs", question).await?;
                for log in found {
                    let block = log.block_number.to::<u64>();
                    // Whoever runs the node can answer anything.
                    if !log.removed
                        && (from..=to).contains(&block)
                        && contracts.contains(&log.address)
                    {
                        logs.insert((block, log.position), log);
                    }
                }
            }
        }
    }

    let known: HashSet<_> = accounts.iter().copied().collect();
    let mut times = BTreeMap::new();
    let mut found = Found::default();
    for ((block, position), log) in logs {
        let time = if let Some(time) = times.get(&block) {
            *time
        } else {
            let time = match log
                .block_timestamp
                .and_then(|seconds| to_time(seconds.to()))
            {
                Some(time) => time,
                None => time_of(node, block).await?,
            };
            times.insert(block, time);
            time
        };
        read(&log, block, position, time, &known, &mut found);
    }
    Ok(found)
}

const fn null_topic() -> Option<B256> {
    None
}

/// Understands one event. What does not look like a payment or an approval is left out.
fn read(
    log: &Log,
    block: u64,
    position: U32,
    time: OffsetDateTime,
    known: &HashSet<Address>,
    found: &mut Found,
) {
    let [kind, first, second] = log.topics[..] else {
        return;
    };
    let (Some(amount), Ok(position)) = (amount(&log.data), i32::try_from(position.to::<u32>()))
    else {
        return;
    };
    let (first, second) = (Address::from_word(first), Address::from_word(second));
    if kind == Erc20::Approval::SIGNATURE_HASH {
        if known.contains(&first) && log.address != NATIVE {
            found.approvals.push(Approval {
                account: first,
                token: log.address,
                spender: second,
                block,
                time,
                is_taken_back: amount.is_zero(),
            });
        }
        return;
    }
    // Anybody can make a token say that nothing was sent from one address to another. Scammers do that to put their
    // own address into the history, in the hope that it gets copied.
    if kind != Erc20::Transfer::SIGNATURE_HASH || amount.is_zero() {
        return;
    }
    let accounts = if first == second {
        vec![first]
    } else {
        vec![first, second]
    };
    for account in accounts
        .into_iter()
        .filter(|account| known.contains(account))
    {
        found.payments.push(Payment {
            account,
            block,
            time,
            position,
            transaction: Some(log.transaction_hash),
            token: Some(log.address).filter(|token| *token != NATIVE),
            sender: Some(first),
            recipient: Some(second),
            amount,
        });
    }
}

fn amount(data: &Bytes) -> Option<U256> {
    (data.len() == 32).then(|| U256::from_be_slice(data))
}

/// When a block was made.
pub async fn time_of(node: &Node, block: u64) -> Result<OffsetDateTime, NodeError> {
    let header: Header = node
        .ask(
            "eth_getBlockByNumber",
            json!([format!("{block:#x}"), false]),
        )
        .await?;
    Ok(to_time(header.timestamp.to()).unwrap_or(OffsetDateTime::UNIX_EPOCH))
}

pub fn to_time(seconds: u64) -> Option<OffsetDateTime> {
    OffsetDateTime::from_unix_timestamp(i64::try_from(seconds).ok()?).ok()
}
