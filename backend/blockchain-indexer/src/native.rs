//! Payments in the currency of a network that has no events for them.
//!
//! The balance says that something has happened, and in which block. Only that block is read then.

use alloy_primitives::{Address, B256, U64, U256};
use common::{
    contracts::{MULTICALL, Multicall3, Question, read, read_many},
    node::{Node, NodeError},
};
use serde::Deserialize;
use serde_json::json;
use time::OffsetDateTime;

use crate::events::{Payment, to_time};

/// The place of a payment that no transaction explains, because a contract made it. A block has only one of them for
/// each account.
const UNEXPLAINED: i32 = -1_000_000;
/// More changes than this wait for the next round.
const MOST_CHANGES: usize = 20;

/// The balance of an account at the end of a block.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Balance {
    pub block: u64,
    pub amount: U256,
}

#[derive(Deserialize)]
struct Block {
    timestamp: U64,
    transactions: Vec<Transaction>,
}

/// A block without its transactions.
#[derive(Deserialize)]
struct Header {
    timestamp: U64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Transaction {
    hash: B256,
    from: Address,
    to: Option<Address>,
    value: U256,
    #[serde(rename = "transactionIndex")]
    index: U64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    status: U64,
    gas_used: U256,
    effective_gas_price: U256,
    /// What Optimism, Base and similar networks charge for the data that they store on Ethereum.
    #[serde(default)]
    l1_fee: Option<U256>,
}

/// The balances of many accounts at the end of one block. `None` if the answer makes no sense.
pub async fn balances(
    node: &Node,
    accounts: &[Address],
    block: u64,
) -> Result<Vec<Option<U256>>, NodeError> {
    let questions = accounts
        .iter()
        .map(|account| {
            Question::new(
                MULTICALL,
                &Multicall3::getEthBalanceCall { account: *account },
            )
        })
        .collect();
    let answers = read_many(node, questions, Some(block)).await?;
    Ok(answers
        .iter()
        .map(|answer| read::<Multicall3::getEthBalanceCall>(answer.as_ref()))
        .collect())
}

/// The last block that is as old as this moment. `None` if that is too long ago.
pub async fn block_at(
    node: &Node,
    moment: OffsetDateTime,
    latest: u64,
    most: u64,
) -> Result<Option<u64>, NodeError> {
    let (mut old, mut young, mut step) = (latest, latest + 1, 1);
    // First backwards in longer and longer steps, then in between. Usually the first look is enough.
    while time_of(node, old).await? > moment {
        if old == 0 || latest - old > most {
            return Ok(None);
        }
        young = old;
        old = old.saturating_sub(step);
        step *= 2;
    }
    while young - old > 1 {
        let middle = old + (young - old) / 2;
        if time_of(node, middle).await? > moment {
            young = middle;
        } else {
            old = middle;
        }
    }
    Ok(Some(old))
}

async fn time_of(node: &Node, block: u64) -> Result<OffsetDateTime, NodeError> {
    let header: Header = node
        .ask(
            "eth_getBlockByNumber",
            json!([format!("{block:#x}"), false]),
        )
        .await?;
    Ok(to_time(header.timestamp.to()).unwrap_or(OffsetDateTime::UNIX_EPOCH))
}

/// Finds out what changed a balance between two blocks. Returns the payments, and how far it got.
pub async fn explain(
    node: &Node,
    account: Address,
    mut known: Balance,
    latest: Balance,
) -> Result<(Vec<Payment>, Balance), NodeError> {
    let mut payments = Vec::new();
    for _ in 0..MOST_CHANGES {
        if known.amount == latest.amount {
            return Ok((payments, latest));
        }
        let next = next_change(node, account, known, latest).await?;
        payments.extend(look_into(node, account, known.amount, next).await?);
        known = next;
    }
    Ok((payments, known))
}

/// The first block after which the balance is another one. Each question halves what is left to search.
async fn next_change(
    node: &Node,
    account: Address,
    known: Balance,
    latest: Balance,
) -> Result<Balance, NodeError> {
    let (mut same, mut different) = (known.block, latest);
    while different.block > same + 1 {
        let middle = same + (different.block - same) / 2;
        let amount: U256 = node
            .ask("eth_getBalance", json!([account, format!("{middle:#x}")]))
            .await?;
        if amount == known.amount {
            same = middle;
        } else {
            different = Balance {
                block: middle,
                amount,
            };
        }
    }
    Ok(different)
}

/// Reads one block and says which payments explain the change.
async fn look_into(
    node: &Node,
    account: Address,
    before: U256,
    after: Balance,
) -> Result<Vec<Payment>, NodeError> {
    let block: Block = node
        .ask(
            "eth_getBlockByNumber",
            json!([format!("{:#x}", after.block), true]),
        )
        .await?;
    let time = to_time(block.timestamp.to()).unwrap_or(OffsetDateTime::UNIX_EPOCH);
    let mut payments = Vec::new();
    // What the transactions of the account and to it add and take. More than the balance can be on both sides.
    let (mut added, mut taken) = (U256::ZERO, U256::ZERO);
    for transaction in block.transactions {
        let (is_sender, is_recipient) =
            (transaction.from == account, transaction.to == Some(account));
        // Somebody can also send nothing to the account. That changes no balance.
        let is_paid = is_recipient && !transaction.value.is_zero();
        if !(is_sender || is_paid) {
            continue;
        }
        let receipt: Option<Receipt> = node
            .ask("eth_getTransactionReceipt", json!([transaction.hash]))
            .await?;
        let Some(receipt) = receipt else { continue };
        if is_sender {
            let gas = receipt.gas_used.saturating_mul(receipt.effective_gas_price);
            taken = taken
                .saturating_add(gas)
                .saturating_add(receipt.l1_fee.unwrap_or_default());
        }
        // One that failed moves nothing, but still costs its fee.
        if receipt.status.is_zero() || transaction.value.is_zero() {
            continue;
        }
        if is_sender {
            taken = taken.saturating_add(transaction.value);
        }
        if is_recipient {
            added = added.saturating_add(transaction.value);
        }
        payments.push(Payment {
            account,
            block: after.block,
            time,
            position: i32::try_from(transaction.index.to::<u64>())
                .map_or(i32::MIN, |index| -1 - index),
            transaction: Some(transaction.hash),
            token: None,
            sender: Some(transaction.from),
            recipient: transaction.to,
            amount: transaction.value,
        });
    }
    // Whatever is still missing came from a contract. The network does not say from which one.
    let expected = before.saturating_add(added).saturating_sub(taken);
    if after.amount > expected {
        payments.push(Payment {
            account,
            block: after.block,
            time,
            position: UNEXPLAINED,
            transaction: None,
            token: None,
            sender: None,
            recipient: Some(account),
            amount: after.amount - expected,
        });
    }
    Ok(payments)
}
