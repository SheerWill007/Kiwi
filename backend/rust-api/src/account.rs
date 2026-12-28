//! What the indexer has found for the account that signed in. The address never appears in a request: it always is
//! the one of the session, so nobody can ask for somebody else's.

use alloy_primitives::{B256, U256};
use axum::{Json, extract::State, http::StatusCode};
use common::{
    contracts::{Erc20, Question, read, read_many},
    database::{to_address, to_amount},
};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};

use crate::{
    app::App,
    error::{ErrorBody, ErrorCode},
    gate::{Body, Query},
    session::Account,
};

const PAGE: u32 = 50;
/// More transactions than this do not wait at the same time, unless somebody plays.
const MOST_WAITING: i64 = 50;

#[derive(Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Token {
    pub address: String,
    pub symbol: String,
    pub name: String,
    pub decimals: i16,
    /// Whether it is on Kiwi's own list. Anybody can make a token with any name.
    pub is_verified: bool,
}

/// A payment to or from the account.
#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    pub chain_id: i64,
    /// Missing if a contract paid in the currency of the network, because most networks do not say which transaction
    /// that was.
    pub transaction: Option<String>,
    pub block: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub time: OffsetDateTime,
    pub sender: Option<String>,
    pub recipient: Option<String>,
    /// Missing for the currency of the network.
    pub token: Option<Token>,
    /// A whole number in the smallest unit.
    pub amount: String,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct TransferPage {
    /// The newest first.
    pub transfers: Vec<Transfer>,
    /// To be sent as `before` to get older ones. Missing if there are none.
    pub next: Option<String>,
    /// Since when this server has looked after the account. It does not know what happened earlier.
    #[serde(with = "time::serde::rfc3339")]
    pub since: OffsetDateTime,
}

#[derive(Deserialize, IntoParams)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[into_params(parameter_in = Query)]
pub struct Which {
    /// Only payments on this network.
    pub chain_id: Option<i64>,
    /// Only payments before this place in the list.
    pub before: Option<String>,
    /// How many, up to 50.
    pub limit: Option<u32>,
}

/// A place in the list of payments.
struct Place {
    time: OffsetDateTime,
    chain_id: i64,
    block: i64,
    position: i32,
}

impl Place {
    fn read(text: &str) -> Option<Self> {
        let mut parts = text.split('.');
        let mut next = || parts.next()?.parse::<i64>().ok();
        let (micros, chain_id, block, position) = (next()?, next()?, next()?, next()?);
        let time = OffsetDateTime::from_unix_timestamp_nanos(i128::from(micros) * 1000).ok()?;
        Some(Self {
            time,
            chain_id,
            block,
            position: position.try_into().ok()?,
        })
    }

    fn write(&self) -> String {
        let Self {
            time,
            chain_id,
            block,
            position,
        } = self;
        format!(
            "{}.{chain_id}.{block}.{position}",
            time.unix_timestamp_nanos() / 1000
        )
    }
}

/// The payments of the account
#[utoipa::path(
    get,
    path = "/account/transfers",
    operation_id = "getTransfers",
    tag = "account",
    security(("token" = [])),
    params(Which),
    responses(
        (status = OK, description = "Payments since the account was connected", body = TransferPage),
        (status = BAD_REQUEST, description = "A place that does not exist", body = ErrorBody),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
    )
)]
pub async fn get_transfers(
    State(app): State<App>,
    account: Account,
    Query(which): Query<Which>,
) -> Result<Json<TransferPage>, ErrorCode> {
    let before = match &which.before {
        None => None,
        Some(text) => Some(Place::read(text).ok_or(ErrorCode::InvalidRequest)?),
    };
    let limit = which.limit.unwrap_or(PAGE).clamp(1, PAGE);
    let mut rows = sqlx::query!(
        r#"SELECT t.chain_id, t.block_number, t.block_time, t.position, t.transaction_hash, t.sender, t.recipient,
                  t.amount, t.token, k.symbol AS "symbol?", k.name AS "name?", k.decimals AS "decimals?",
                  k.is_verified AS "is_verified?"
           FROM token_transfers t LEFT JOIN tokens k ON k.chain_id = t.chain_id AND k.address = t.token
           WHERE t.account = $1 AND ($2::bigint IS NULL OR t.chain_id = $2)
             AND ($3::timestamptz IS NULL
                  OR (t.block_time, t.chain_id, t.block_number, t.position) < ($3, $4::bigint, $5::bigint, $6::integer))
           ORDER BY t.block_time DESC, t.chain_id DESC, t.block_number DESC, t.position DESC
           LIMIT $7"#,
        account.address.as_slice(),
        which.chain_id,
        before.as_ref().map(|place| place.time),
        before.as_ref().map(|place| place.chain_id),
        before.as_ref().map(|place| place.block),
        before.as_ref().map(|place| place.position),
        i64::from(limit) + 1
    )
    .fetch_all(&app.pool)
    .await?;

    let has_more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    let next = rows.last().filter(|_| has_more).map(|row| {
        Place {
            time: row.block_time,
            chain_id: row.chain_id,
            block: row.block_number,
            position: row.position,
        }
        .write()
    });
    let transfers = rows
        .into_iter()
        .map(|row| {
            let token = match (row.token, row.symbol, row.name, row.decimals) {
                (Some(address), Some(symbol), Some(name), Some(decimals)) => Some(Token {
                    address: text(&address)?,
                    symbol,
                    name,
                    decimals,
                    is_verified: row.is_verified.unwrap_or(false),
                }),
                _ => None,
            };
            Some(Transfer {
                chain_id: row.chain_id,
                transaction: row
                    .transaction_hash
                    .and_then(|hash| Some(B256::try_from(hash.as_slice()).ok()?.to_string())),
                block: row.block_number,
                time: row.block_time,
                sender: row.sender.and_then(|address| text(&address)),
                recipient: row.recipient.and_then(|address| text(&address)),
                token,
                amount: to_amount(&row.amount)?.to_string(),
            })
        })
        .collect::<Option<_>>()
        .ok_or(ErrorCode::Internal)?;
    Ok(Json(TransferPage {
        transfers,
        next,
        since: account.followed_since,
    }))
}

/// Addresses are always written with their checksum.
fn text(address: &[u8]) -> Option<String> {
    Some(to_address(address)?.to_checksum(None))
}

/// Somebody who may spend a token of the account.
#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub chain_id: i64,
    pub token: Token,
    /// Usually a contract.
    pub spender: String,
    /// How much is left, as a whole number in the smallest unit.
    pub amount: String,
    /// Whether this is more than anybody could ever own.
    pub is_unlimited: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub approved_at: OffsetDateTime,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalList {
    pub approvals: Vec<Approval>,
    /// Networks that do not answer right now, so their approvals are missing.
    pub unreachable: Vec<i64>,
    /// Since when this server has looked after the account. It does not know what was approved earlier.
    #[serde(with = "time::serde::rfc3339")]
    pub since: OffsetDateTime,
}

/// Who may spend tokens of the account
#[utoipa::path(
    get,
    path = "/account/approvals",
    operation_id = "getApprovals",
    tag = "account",
    security(("token" = [])),
    responses(
        (status = OK, description = "Approvals that are still valid now", body = ApprovalList),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
    )
)]
pub async fn get_approvals(
    State(app): State<App>,
    account: Account,
) -> Result<Json<ApprovalList>, ErrorCode> {
    let rows = sqlx::query!(
        "SELECT a.chain_id, a.token, a.spender, a.approved_at, k.symbol, k.name, k.decimals, k.is_verified
         FROM token_approvals a JOIN tokens k ON k.chain_id = a.chain_id AND k.address = a.token
         WHERE a.account = $1 ORDER BY a.approved_at DESC LIMIT 500",
        account.address.as_slice()
    )
    .fetch_all(&app.pool)
    .await?;

    let (mut approvals, mut unreachable) = (Vec::new(), Vec::new());
    for place in app.places.iter() {
        let here: Vec<_> = rows
            .iter()
            .filter(|row| row.chain_id == place.network.chain_id)
            .collect();
        let questions = here.iter().filter_map(|row| {
            let (token, spender) = (to_address(&row.token)?, to_address(&row.spender)?);
            Some(Question::new(
                token,
                &Erc20::allowanceCall {
                    owner: account.address,
                    spender,
                },
            ))
        });
        // What was approved may be spent or taken back by now. Only the contract knows.
        let Ok(answers) = read_many(&place.node, questions.collect(), None).await else {
            unreachable.push(place.network.chain_id);
            continue;
        };
        for (row, answer) in here.into_iter().zip(&answers) {
            let amount = read::<Erc20::allowanceCall>(answer.as_ref()).unwrap_or_default();
            if amount.is_zero() {
                continue;
            }
            approvals.push(Approval {
                chain_id: row.chain_id,
                token: Token {
                    address: text(&row.token).ok_or(ErrorCode::Internal)?,
                    symbol: row.symbol.clone(),
                    name: row.name.clone(),
                    decimals: row.decimals,
                    is_verified: row.is_verified,
                },
                spender: text(&row.spender).ok_or(ErrorCode::Internal)?,
                amount: amount.to_string(),
                is_unlimited: amount >= U256::from(1) << 128,
                approved_at: row.approved_at,
            });
        }
    }
    approvals.sort_by_key(|approval| std::cmp::Reverse(approval.approved_at));
    Ok(Json(ApprovalList {
        approvals,
        unreachable,
        since: account.followed_since,
    }))
}

/// A transaction that the wallet has just sent.
#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Sent {
    pub chain_id: i64,
    pub hash: String,
}

/// Follow a transaction and send news about it
#[utoipa::path(
    post,
    path = "/account/transactions",
    operation_id = "followTransaction",
    tag = "account",
    security(("token" = [])),
    request_body = Sent,
    responses(
        (status = NO_CONTENT, description = "The server follows it"),
        (status = BAD_REQUEST, description = "This is no transaction, or too many are waiting", body = ErrorBody),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
        (status = NOT_FOUND, description = "This server does not know the network", body = ErrorBody),
    )
)]
pub async fn follow_transaction(
    State(app): State<App>,
    account: Account,
    Body(sent): Body<Sent>,
) -> Result<StatusCode, ErrorCode> {
    app.place(sent.chain_id)?;
    let hash: B256 = sent.hash.parse().map_err(|_| ErrorCode::InvalidRequest)?;
    let done = sqlx::query!(
        "INSERT INTO transactions (account, chain_id, hash, status)
         SELECT $1, $2, $3, 'pending'
         WHERE (SELECT count(*) FROM transactions WHERE account = $1 AND status = 'pending') < $4
         ON CONFLICT DO NOTHING",
        account.address.as_slice(),
        sent.chain_id,
        hash.as_slice(),
        MOST_WAITING
    )
    .execute(&app.pool)
    .await?;
    if done.rows_affected() == 1 {
        app.cache.wait_for(sent.chain_id, hash).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Which news somebody wants to be told about, even if they are not looking.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Notifications {
    /// Money has arrived.
    pub incoming: bool,
    /// Something that was sent is through, or has failed.
    pub finished: bool,
    /// Somebody may spend a token.
    pub approvals: bool,
}

impl Default for Notifications {
    fn default() -> Self {
        Self {
            incoming: true,
            finished: true,
            approvals: true,
        }
    }
}

pub async fn load_notifications(
    app: &App,
    user_id: uuid::Uuid,
) -> Result<Notifications, ErrorCode> {
    let found = sqlx::query_as!(
        Notifications,
        "SELECT incoming, finished, approvals FROM notification_preferences WHERE user_id = $1",
        user_id
    )
    .fetch_optional(&app.pool)
    .await?;
    Ok(found.unwrap_or_default())
}

/// Which news are worth a notification
#[utoipa::path(
    get,
    path = "/account/notifications",
    operation_id = "getNotifications",
    tag = "account",
    security(("token" = [])),
    responses(
        (status = OK, description = "The choice of the user, or everything", body = Notifications),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
    )
)]
pub async fn get_notifications(
    State(app): State<App>,
    account: Account,
) -> Result<Json<Notifications>, ErrorCode> {
    Ok(Json(load_notifications(&app, account.user_id).await?))
}

/// Choose which news are worth a notification
#[utoipa::path(
    put,
    path = "/account/notifications",
    operation_id = "setNotifications",
    tag = "account",
    security(("token" = [])),
    request_body = Notifications,
    responses(
        (status = NO_CONTENT, description = "Stored"),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
    )
)]
pub async fn set_notifications(
    State(app): State<App>,
    account: Account,
    Body(wanted): Body<Notifications>,
) -> Result<StatusCode, ErrorCode> {
    sqlx::query!(
        "INSERT INTO notification_preferences (user_id, incoming, finished, approvals) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE
         SET incoming = excluded.incoming, finished = excluded.finished, approvals = excluded.approvals",
        account.user_id,
        wanted.incoming,
        wanted.finished,
        wanted.approvals
    )
    .execute(&app.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_in_the_list_survives_the_way_to_the_wallet_and_back() {
        let time = OffsetDateTime::from_unix_timestamp_nanos(1_798_459_200_123_456_000).unwrap();
        let place = Place {
            time,
            chain_id: 1,
            block: 26_728_345,
            position: -3,
        };

        let text = place.write();
        let back = Place::read(&text).unwrap();

        assert_eq!(text, "1798459200123456.1.26728345.-3");
        assert_eq!(
            (back.time, back.chain_id, back.block, back.position),
            (time, 1, 26_728_345, -3)
        );
        for wrong in [
            "",
            "1.2.3",
            "a.b.c.d",
            "1.2.3.99999999999",
            "99999999999999999999.1.1.1",
        ] {
            assert!(Place::read(wrong).is_none(), "{wrong}");
        }
    }
}
