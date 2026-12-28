//! What the indexer keeps in the database.

use std::collections::{BTreeMap, BTreeSet};

use alloy_primitives::{Address, B256, U256};
use common::database::{to_address, to_amount, to_decimal};
use sqlx::{PgPool, PgTransaction};
use time::OffsetDateTime;

use crate::{
    events::{Approval, Payment},
    native::Balance,
};

/// How far the indexer has got on a network.
pub async fn indexed_block(pool: &PgPool, chain_id: i64) -> Result<Option<u64>, sqlx::Error> {
    let found = sqlx::query_scalar!(
        "SELECT indexed_block FROM networks WHERE chain_id = $1",
        chain_id
    )
    .fetch_optional(pool)
    .await?
    .flatten();
    Ok(found.and_then(|block| block.try_into().ok()))
}

/// Notes how far the indexer has got. After a gap, the network is complete only from now on.
pub async fn set_indexed_block(
    pool: &PgPool,
    chain_id: i64,
    block: u64,
    has_gap: bool,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE networks SET indexed_block = $2, indexed_at = now(),
             complete_since = CASE WHEN $3 THEN now() ELSE coalesce(complete_since, now()) END
         WHERE chain_id = $1",
        chain_id,
        to_number(block),
        has_gap
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// An account that the indexer looks after.
pub struct Followed {
    pub address: Address,
    /// When it was connected.
    pub since: OffsetDateTime,
}

pub async fn accounts(pool: &PgPool) -> Result<Vec<Followed>, sqlx::Error> {
    let found = sqlx::query!("SELECT address, followed_since FROM accounts ORDER BY address")
        .fetch_all(pool)
        .await?;
    Ok(found
        .into_iter()
        .filter_map(|row| {
            Some(Followed {
                address: to_address(&row.address)?,
                since: row.followed_since,
            })
        })
        .collect())
}

/// Replaces what is known about some blocks. Returns the accounts for which something is different now.
///
/// The last blocks are read again and again, because a network can change its mind about them. Then a payment that was
/// there before is missing now, and has to go.
pub async fn replace_payments(
    pool: &PgPool,
    chain_id: i64,
    from: u64,
    to: u64,
    payments: &[Payment],
) -> Result<BTreeSet<Address>, sqlx::Error> {
    let mut change = pool.begin().await?;
    let known = sqlx::query!(
        "SELECT account, block_number, position, transaction_hash FROM token_transfers
         WHERE chain_id = $1 AND block_number BETWEEN $2 AND $3 AND position >= 0",
        chain_id,
        to_number(from),
        to_number(to)
    )
    .fetch_all(&mut *change)
    .await?;
    // The same place in the same block can hold another transaction after such a change.
    let mut old: BTreeMap<_, _> = known
        .into_iter()
        .filter_map(|row| {
            let transaction = row
                .transaction_hash
                .and_then(|hash| B256::try_from(hash.as_slice()).ok());
            Some((
                (to_address(&row.account)?, row.block_number, row.position),
                transaction,
            ))
        })
        .collect();

    let mut changed = BTreeSet::new();
    let mut new = Vec::new();
    for payment in payments {
        let place = (payment.account, to_number(payment.block), payment.position);
        if old.get(&place) == Some(&payment.transaction) {
            old.remove(&place);
        } else {
            new.push(payment);
        }
    }
    for (account, block, position) in old.into_keys() {
        sqlx::query!(
            "DELETE FROM token_transfers
             WHERE account = $1 AND chain_id = $2 AND block_number = $3 AND position = $4",
            account.as_slice(),
            chain_id,
            block,
            position
        )
        .execute(&mut *change)
        .await?;
        changed.insert(account);
    }
    for payment in new {
        if insert(&mut change, chain_id, payment).await? {
            changed.insert(payment.account);
        }
    }
    change.commit().await?;
    Ok(changed)
}

/// Adds one payment. If the account has left in the meantime, nothing is stored.
async fn insert(
    change: &mut PgTransaction<'_>,
    chain_id: i64,
    payment: &Payment,
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query!(
        "INSERT INTO token_transfers
             (account, chain_id, block_number, block_time, position, transaction_hash, token, sender, recipient, amount)
         SELECT address, $2, $3, $4, $5, $6, $7, $8, $9, $10 FROM accounts WHERE address = $1
         ON CONFLICT DO NOTHING",
        payment.account.as_slice(),
        chain_id,
        to_number(payment.block),
        payment.time,
        payment.position,
        payment.transaction.as_ref().map(B256::as_slice),
        payment.token.as_ref().map(|address| address.as_slice()),
        payment.sender.as_ref().map(|address| address.as_slice()),
        payment.recipient.as_ref().map(|address| address.as_slice()),
        to_decimal(payment.amount)
    )
    .execute(&mut **change)
    .await?;
    Ok(done.rows_affected() == 1)
}

/// Notes who may spend something. Returns the accounts for which something is different now.
pub async fn store_approvals(
    pool: &PgPool,
    chain_id: i64,
    approvals: &[Approval],
) -> Result<BTreeSet<Address>, sqlx::Error> {
    let mut changed = BTreeSet::new();
    for approval in approvals {
        let (account, token) = (approval.account.as_slice(), approval.token.as_slice());
        let (spender, block) = (approval.spender.as_slice(), to_number(approval.block));
        // An older event must not undo a newer one, because the last blocks are read more than once.
        let done = if approval.is_taken_back {
            sqlx::query!(
                "DELETE FROM token_approvals
                 WHERE account = $1 AND chain_id = $2 AND token = $3 AND spender = $4 AND block_number < $5",
                account,
                chain_id,
                token,
                spender,
                block
            )
            .execute(pool)
            .await?
        } else {
            sqlx::query!(
                "INSERT INTO token_approvals (account, chain_id, token, spender, block_number, approved_at)
                 SELECT address, $2, $3, $4, $5, $6 FROM accounts WHERE address = $1
                 ON CONFLICT (account, chain_id, token, spender) DO UPDATE
                 SET block_number = excluded.block_number, approved_at = excluded.approved_at
                 WHERE token_approvals.block_number < excluded.block_number",
                account,
                chain_id,
                token,
                spender,
                block,
                approval.time
            )
            .execute(pool)
            .await?
        };
        if done.rows_affected() > 0 {
            changed.insert(approval.account);
        }
    }
    Ok(changed)
}

/// The last known balances, for accounts that have one.
pub async fn balances(
    pool: &PgPool,
    chain_id: i64,
) -> Result<BTreeMap<Address, Balance>, sqlx::Error> {
    let rows = sqlx::query!(
        "SELECT account, block_number, amount FROM native_balances WHERE chain_id = $1",
        chain_id
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|row| {
            let balance = Balance {
                block: row.block_number.try_into().ok()?,
                amount: to_amount(&row.amount)?,
            };
            Some((to_address(&row.account)?, balance))
        })
        .collect())
}

/// Stores payments in the currency of the network together with the balance that they lead to, so that none of them is
/// found twice or never.
pub async fn store_native(
    pool: &PgPool,
    chain_id: i64,
    account: Address,
    payments: &[Payment],
    balance: Balance,
) -> Result<bool, sqlx::Error> {
    let mut change = pool.begin().await?;
    let mut is_new = false;
    for payment in payments {
        is_new |= insert(&mut change, chain_id, payment).await?;
    }
    sqlx::query!(
        "INSERT INTO native_balances (account, chain_id, block_number, amount)
         SELECT address, $2, $3, $4 FROM accounts WHERE address = $1
         ON CONFLICT (account, chain_id) DO UPDATE SET block_number = excluded.block_number, amount = excluded.amount",
        account.as_slice(),
        chain_id,
        to_number(balance.block),
        to_decimal(balance.amount)
    )
    .execute(&mut *change)
    .await?;
    change.commit().await?;
    Ok(is_new)
}

/// Blocks in which the network itself has reported payments of an account in its own currency.
pub async fn has_event(
    pool: &PgPool,
    chain_id: i64,
    account: Address,
    block: u64,
) -> Result<bool, sqlx::Error> {
    let found = sqlx::query_scalar!(
        r#"SELECT EXISTS (
               SELECT FROM token_transfers
               WHERE account = $1 AND chain_id = $2 AND block_number = $3 AND position >= 0 AND token IS NULL
           ) AS "found!""#,
        account.as_slice(),
        chain_id,
        to_number(block)
    )
    .fetch_one(pool)
    .await?;
    Ok(found)
}

/// A transaction that somebody waits for.
pub struct Waiting {
    pub accounts: Vec<Address>,
    pub is_old: bool,
}

pub async fn waiting(pool: &PgPool, chain_id: i64) -> Result<BTreeMap<B256, Waiting>, sqlx::Error> {
    let rows = sqlx::query!(
        r#"SELECT account, hash, created_at < now() - interval '6 hours' AS "is_old!"
           FROM transactions WHERE chain_id = $1 AND status = 'pending'"#,
        chain_id
    )
    .fetch_all(pool)
    .await?;
    let mut found = BTreeMap::new();
    for row in rows {
        let (Ok(hash), Some(account)) = (
            B256::try_from(row.hash.as_slice()),
            to_address(&row.account),
        ) else {
            continue;
        };
        let waiting = found.entry(hash).or_insert_with(|| Waiting {
            accounts: Vec::new(),
            is_old: row.is_old,
        });
        waiting.accounts.push(account);
    }
    Ok(found)
}

pub async fn finish(
    pool: &PgPool,
    chain_id: i64,
    transaction: B256,
    status: &str,
    block: Option<u64>,
    fee: Option<U256>,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE transactions SET status = $3, block_number = $4, fee = $5
         WHERE chain_id = $1 AND hash = $2 AND status = 'pending'",
        chain_id,
        transaction.as_slice(),
        status,
        block.map(to_number),
        fee.map(to_decimal)
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// Block numbers are far below this limit on every network.
fn to_number(block: u64) -> i64 {
    i64::try_from(block).unwrap_or(i64::MAX)
}
