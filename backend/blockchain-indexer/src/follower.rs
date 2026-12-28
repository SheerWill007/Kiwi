use std::collections::BTreeSet;

use alloy_primitives::{Address, B256, U64, U256};
use common::{
    cache::{Cache, News},
    networks::Network,
    node::{Node, NodeError, Problem},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use time::Duration;

use crate::{
    events::{self, NATIVE},
    native::{self, Balance},
    store::{self, Followed},
};

/// The last blocks are read again every time, because a network can still change its mind about them.
const OVERLAP: u64 = 90;
/// Free nodes answer questions about this many blocks.
const RANGE: u64 = 900;
/// After a longer break, what happened in between is lost.
const MOST_BEHIND: u64 = 20 * RANGE;

/// Follows one network.
pub struct Follower {
    pool: PgPool,
    cache: Cache,
    node: Node,
    network: Network,
    /// Payments without events are looked at this many blocks later, because nobody reads those blocks again.
    delay: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum IndexError {
    #[error(transparent)]
    Node(#[from] NodeError),
    /// The messages of the database can contain addresses, so this one does not pass them on.
    #[error("the database does not answer, or refused something")]
    Database(#[from] sqlx::Error),
    #[error("redis does not answer")]
    Cache(#[from] redis::RedisError),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    status: U64,
    block_number: U64,
    gas_used: U256,
    effective_gas_price: U256,
    #[serde(default)]
    l1_fee: Option<U256>,
}

impl Follower {
    /// # Errors
    ///
    /// If this computer cannot make encrypted connections.
    pub fn new(pool: PgPool, cache: Cache, network: Network) -> Result<Self, reqwest::Error> {
        let delay = match network.chain_id {
            1 | 11_155_111 => 3,
            137 => 30,
            _ => 15,
        };
        Ok(Self {
            pool,
            cache,
            node: Node::new(&network)?,
            network,
            delay,
        })
    }

    /// For tests, where every block is final.
    #[must_use]
    pub const fn without_delay(mut self) -> Self {
        self.delay = 0;
        self
    }

    /// Looks at everything that is new since the last time, and tells the wallets about it.
    ///
    /// # Errors
    ///
    /// If a node, the database or Redis does not answer. Nothing is lost then, and the next round tries again.
    pub async fn round(&self) -> Result<(), IndexError> {
        let chain_id = self.network.chain_id;
        let head: U64 = self.node.ask("eth_blockNumber", json!([])).await?;
        let head: u64 = head.to();
        let accounts = store::accounts(&self.pool).await?;
        let known = store::indexed_block(&self.pool, chain_id).await?;

        let has_gap = if accounts.is_empty() {
            false
        } else {
            let has_gap = self.read_events(&accounts, known, head).await?;
            self.watch_balances(&accounts, head.saturating_sub(self.delay))
                .await?
                || has_gap
        };
        self.check_transactions().await?;
        store::set_indexed_block(&self.pool, chain_id, head, has_gap).await?;
        Ok(())
    }

    /// Reads all events since the last time. Returns whether some blocks could not be read.
    async fn read_events(
        &self,
        accounts: &[Followed],
        known: Option<u64>,
        head: u64,
    ) -> Result<bool, IndexError> {
        let chain_id = self.network.chain_id;
        let accounts: Vec<_> = accounts.iter().map(|account| account.address).collect();
        let mut contracts: Vec<_> = self
            .network
            .tokens
            .iter()
            .map(|token| token.address)
            .collect();
        contracts.push(NATIVE);

        let mut from = known.unwrap_or(head).min(head).saturating_sub(OVERLAP);
        let mut has_gap = false;
        if head - from > MOST_BEHIND {
            (from, has_gap) = (head - RANGE, true);
        }
        while from <= head {
            let to = (from + RANGE - 1).min(head);
            match events::find(&self.node, &accounts, &contracts, from, to).await {
                Ok(found) => {
                    let paid =
                        store::replace_payments(&self.pool, chain_id, from, to, &found.payments)
                            .await?;
                    let approved =
                        store::store_approvals(&self.pool, chain_id, &found.approvals).await?;
                    self.announce(paid, News::Transfers { chain_id }).await?;
                    self.announce(approved, News::Approvals { chain_id })
                        .await?;
                }
                // The nodes no longer have these blocks. Waiting would not bring them back.
                Err(error) if to < head && is_refusal(&error) => has_gap = true,
                Err(error) => return Err(error.into()),
            }
            from = to + 1;
        }
        Ok(has_gap)
    }

    /// Finds payments in the currency of the network. Returns whether some could not be explained any more.
    async fn watch_balances(&self, accounts: &[Followed], block: u64) -> Result<bool, IndexError> {
        let chain_id = self.network.chain_id;
        let known = store::balances(&self.pool, chain_id).await?;
        let addresses: Vec<_> = accounts.iter().map(|account| account.address).collect();
        let amounts = native::balances(&self.node, &addresses, block).await?;
        let mut has_gap = false;
        for (followed, amount) in accounts.iter().zip(amounts) {
            let account = &followed.address;
            let Some(amount) = amount else { continue };
            let latest = Balance { block, amount };
            let known = match known.get(account) {
                Some(known) if known.block >= block => continue,
                Some(known) => Some(*known),
                None => self.balance_at_start(followed, latest).await?,
            };
            let explained = if let Some(known) = known {
                native::explain(&self.node, *account, known, latest).await
            } else {
                // From here on, then. What happened before is lost.
                has_gap = true;
                Ok((Vec::new(), latest))
            };
            let (payments, balance) = match explained {
                Ok(explained) => explained,
                Err(error) if is_refusal(&error) => {
                    has_gap = true;
                    (Vec::new(), latest)
                }
                Err(error) => return Err(error.into()),
            };
            let mut new = Vec::new();
            for payment in payments {
                // Some networks have events for this too. Then it is already there.
                if !store::has_event(&self.pool, chain_id, *account, payment.block).await? {
                    new.push(payment);
                }
            }
            if store::store_native(&self.pool, chain_id, *account, &new, balance).await? {
                self.announce(BTreeSet::from([*account]), News::Transfers { chain_id })
                    .await?;
            }
        }
        Ok(has_gap)
    }

    /// What an account had when it was connected, because everything after that is news. `None` if the nodes no longer
    /// know it.
    async fn balance_at_start(
        &self,
        account: &Followed,
        latest: Balance,
    ) -> Result<Option<Balance>, IndexError> {
        // Blocks only know whole seconds.
        let moment = account.since - Duration::seconds(1);
        let found = async {
            let start = native::block_at(&self.node, moment, latest.block, MOST_BEHIND).await?;
            let Some(block) = start else { return Ok(None) };
            let amounts = native::balances(&self.node, &[account.address], block).await?;
            Ok(amounts
                .first()
                .copied()
                .flatten()
                .map(|amount| Balance { block, amount }))
        };
        match found.await {
            Err(error) if is_refusal(&error) => Ok(None),
            found => Ok(found?),
        }
    }

    /// Finds out what became of transactions that a wallet waits for.
    async fn check_transactions(&self) -> Result<(), IndexError> {
        let chain_id = self.network.chain_id;
        let waiting = store::waiting(&self.pool, chain_id).await?;
        // Redis may have forgotten them, or still know some that nobody waits for any more.
        for transaction in self.cache.waiting(chain_id).await? {
            if !waiting.contains_key(&transaction) {
                self.cache.stop_waiting(chain_id, transaction).await?;
            }
        }
        for (hash, waiting) in waiting {
            let receipt: Option<Receipt> = self.receipt(hash).await?;
            match receipt {
                Some(receipt) => {
                    let status = if receipt.status.is_zero() {
                        "failed"
                    } else {
                        "confirmed"
                    };
                    let gas = receipt.gas_used.saturating_mul(receipt.effective_gas_price);
                    let fee = gas.saturating_add(receipt.l1_fee.unwrap_or_default());
                    let block = receipt.block_number.to();
                    store::finish(&self.pool, chain_id, hash, status, Some(block), Some(fee))
                        .await?;
                }
                None if waiting.is_old => {
                    store::finish(&self.pool, chain_id, hash, "dropped", None, None).await?;
                }
                None => {
                    self.cache.wait_for(chain_id, hash).await?;
                    continue;
                }
            }
            self.cache.stop_waiting(chain_id, hash).await?;
            self.announce(
                waiting.accounts.into_iter().collect(),
                News::Transaction { chain_id, hash },
            )
            .await?;
        }
        Ok(())
    }

    /// Free nodes refuse to talk about transactions that they do not know, which means the same as nothing.
    async fn receipt(&self, hash: B256) -> Result<Option<Receipt>, IndexError> {
        match self
            .node
            .ask::<Option<Value>>("eth_getTransactionReceipt", json!([hash]))
            .await
        {
            Ok(receipt) => Ok(receipt.and_then(|receipt| serde_json::from_value(receipt).ok())),
            Err(error) if is_refusal(&error) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    async fn announce(&self, accounts: BTreeSet<Address>, news: News) -> Result<(), IndexError> {
        for account in accounts {
            self.cache.announce(account, news).await?;
        }
        Ok(())
    }
}

/// Whether every node said no to this question. That will not change by asking again.
fn is_refusal(error: &NodeError) -> bool {
    !error.problems.is_empty()
        && error
            .problems
            .iter()
            .all(|(_, problem)| *problem == Problem::Refused)
}
