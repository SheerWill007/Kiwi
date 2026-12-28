//! Signing in with a signature of the wallet, as in EIP-4361. There are no passwords.
//!
//! The server never reads a text that somebody else wrote. It hands out a code, and later builds the only text that
//! fits this code itself. A signature for another server, another purpose or an old code cannot match it.

use std::{str::FromStr, time::Duration};

use alloy_primitives::{Address, hex};
use axum::{Json, extract::State, http::StatusCode};
use common::cache::Cache;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use time::{OffsetDateTime, UtcOffset, format_description::well_known::Rfc3339};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    app::App,
    error::{ErrorBody, ErrorCode},
    gate::{Body, Client, allow},
    session::{Session, hash},
    signature::signer_of,
};

const CODE_LIFETIME: Duration = Duration::from_mins(5);
const SESSION_LIFETIME: Duration = Duration::from_hours(30 * 24);
/// How often one client may try in a minute.
const TRIES: u64 = 20;

/// What the wallet has to put into the text that it signs.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Challenge {
    /// Can be used once.
    pub nonce: String,
    #[serde(with = "time::serde::rfc3339")]
    pub issued_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub expires_at: OffsetDateTime,
}

/// What somebody signs in for. It is part of the text, so the user knows it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum Purpose {
    /// The payments and approvals of this account.
    Account,
    /// A place for encrypted names and settings. The address stands for the wallet and is no account.
    Metadata,
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SignIn {
    pub address: String,
    pub nonce: String,
    pub purpose: Purpose,
    /// Of the whole text, made with `personal_sign`.
    pub signature: String,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct NewSession {
    /// To be sent with every request, as `Authorization: Bearer …`. It is shown only now.
    pub token: String,
    #[serde(with = "time::serde::rfc3339")]
    pub expires_at: OffsetDateTime,
}

impl Purpose {
    const fn statement(self) -> &'static str {
        match self {
            Self::Account => {
                "Show the payments and approvals of this account in Kiwi Wallet. This costs nothing and moves no money."
            }
            Self::Metadata => {
                "Keep encrypted names and settings of Kiwi Wallet. This costs nothing and moves no money."
            }
        }
    }
}

/// The text to sign. The wallet builds the same one, so it never signs something that a server wrote.
#[must_use]
pub fn text(server: &Url, address: Address, purpose: Purpose, challenge: &Challenge) -> String {
    let host = server.host_str().unwrap_or_default();
    let host = server
        .port()
        .map_or_else(|| host.to_owned(), |port| format!("{host}:{port}"));
    let time = |time: OffsetDateTime| time.format(&Rfc3339).unwrap_or_default();
    format!(
        "{host} wants you to sign in with your Ethereum account:\n{address}\n\n{statement}\n\nURI: {uri}\nVersion: 1\nChain ID: 1\nNonce: {nonce}\nIssued At: {issued}\nExpiration Time: {expires}",
        address = address.to_checksum(None),
        statement = purpose.statement(),
        uri = server.origin().ascii_serialization(),
        nonce = challenge.nonce,
        issued = time(challenge.issued_at),
        expires = time(challenge.expires_at),
    )
}

/// Ask for a code to sign in with
#[utoipa::path(
    post,
    path = "/auth/challenges",
    operation_id = "createChallenge",
    tag = "session",
    responses(
        (status = CREATED, description = "A code that works once, for five minutes", body = Challenge),
        (status = TOO_MANY_REQUESTS, description = "Too many attempts", body = ErrorBody),
    )
)]
pub async fn create_challenge(
    State(app): State<App>,
    Client(client): Client,
) -> Result<(StatusCode, Json<Challenge>), ErrorCode> {
    allow(&app, "sign-in", client, TRIES).await?;
    let issued_at = now();
    let challenge = Challenge {
        nonce: random::<16>()?,
        issued_at,
        expires_at: issued_at + CODE_LIFETIME,
    };
    app.cache
        .store(&key(&challenge.nonce), &challenge, CODE_LIFETIME)
        .await?;
    Ok((StatusCode::CREATED, Json(challenge)))
}

/// Sign in with the signed text
#[utoipa::path(
    post,
    path = "/auth/sessions",
    operation_id = "createSession",
    tag = "session",
    request_body = SignIn,
    responses(
        (status = CREATED, description = "Signed in", body = NewSession),
        (status = BAD_REQUEST, description = "The code or the signature is not right", body = ErrorBody),
        (status = TOO_MANY_REQUESTS, description = "Too many attempts", body = ErrorBody),
    )
)]
pub async fn create_session(
    State(app): State<App>,
    Client(client): Client,
    Body(input): Body<SignIn>,
) -> Result<(StatusCode, Json<NewSession>), ErrorCode> {
    allow(&app, "sign-in", client, TRIES).await?;
    // Also gone if the rest fails, so nobody can try many signatures for one code.
    let challenge = take(&app.cache, &input.nonce)
        .await?
        .ok_or(ErrorCode::SignInFailed)?;
    let address = Address::from_str(&input.address).map_err(|_| ErrorCode::InvalidRequest)?;
    let text = text(&app.config.public_url, address, input.purpose, &challenge);
    if signer_of(&text, &input.signature) != Some(address) {
        return Err(ErrorCode::SignInFailed);
    }

    let token = format!("kiwi_{}", random::<32>()?);
    let hash = hash(&token);
    let expires_at = now() + SESSION_LIFETIME;
    let mut change = app.pool.begin().await?;
    let user_id = sqlx::query_scalar!(
        "INSERT INTO users (id, address) VALUES ($1, $2)
         ON CONFLICT (address) DO UPDATE SET last_seen_on = current_date RETURNING id",
        Uuid::now_v7(),
        address.as_slice()
    )
    .fetch_one(&mut *change)
    .await?;
    if input.purpose == Purpose::Account {
        sqlx::query!(
            "INSERT INTO accounts (address, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            address.as_slice(),
            user_id
        )
        .execute(&mut *change)
        .await?;
    }
    sqlx::query!(
        "INSERT INTO user_sessions (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)",
        Uuid::now_v7(),
        user_id,
        hash.as_slice(),
        expires_at
    )
    .execute(&mut *change)
    .await?;
    record(&mut change, Some(user_id), "signed_in").await?;
    change.commit().await?;
    Ok((StatusCode::CREATED, Json(NewSession { token, expires_at })))
}

/// Sign out here
#[utoipa::path(
    delete,
    path = "/auth/sessions/current",
    operation_id = "deleteCurrentSession",
    tag = "session",
    security(("token" = [])),
    responses(
        (status = NO_CONTENT, description = "The token no longer works"),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
    )
)]
pub async fn delete_current_session(
    State(app): State<App>,
    session: Session,
) -> Result<StatusCode, ErrorCode> {
    let mut change = app.pool.begin().await?;
    sqlx::query!("DELETE FROM user_sessions WHERE id = $1", session.id)
        .execute(&mut *change)
        .await?;
    record(&mut change, Some(session.user_id), "signed_out").await?;
    change.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Sign out on all devices
#[utoipa::path(
    delete,
    path = "/auth/sessions",
    operation_id = "deleteAllSessions",
    tag = "session",
    security(("token" = [])),
    responses(
        (status = NO_CONTENT, description = "No token of this address works any more"),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
    )
)]
pub async fn delete_all_sessions(
    State(app): State<App>,
    session: Session,
) -> Result<StatusCode, ErrorCode> {
    let mut change = app.pool.begin().await?;
    sqlx::query!(
        "DELETE FROM user_sessions WHERE user_id = $1",
        session.user_id
    )
    .execute(&mut *change)
    .await?;
    record(&mut change, Some(session.user_id), "signed_out_everywhere").await?;
    change.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Delete everything that this server knows about the address
#[utoipa::path(
    delete,
    path = "/me",
    operation_id = "deleteEverything",
    tag = "session",
    security(("token" = [])),
    responses(
        (status = NO_CONTENT, description = "Nothing is left"),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
    )
)]
pub async fn delete_everything(
    State(app): State<App>,
    session: Session,
) -> Result<StatusCode, ErrorCode> {
    let mut change = app.pool.begin().await?;
    sqlx::query!("DELETE FROM users WHERE id = $1", session.user_id)
        .execute(&mut *change)
        .await?;
    record(&mut change, None, "data_deleted").await?;
    change.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Notes that something happened, without saying to whom once they have left.
pub async fn record(
    change: &mut sqlx::PgTransaction<'_>,
    user_id: Option<Uuid>,
    kind: &str,
) -> Result<(), ErrorCode> {
    sqlx::query!(
        "INSERT INTO audit_events (id, user_id, kind) VALUES ($1, $2, $3)",
        Uuid::now_v7(),
        user_id,
        kind
    )
    .execute(&mut **change)
    .await?;
    Ok(())
}

async fn take(cache: &Cache, nonce: &str) -> Result<Option<Challenge>, ErrorCode> {
    let is_ours = nonce.len() == 32 && nonce.bytes().all(|byte| byte.is_ascii_hexdigit());
    if is_ours {
        Ok(cache.take(&key(nonce)).await?)
    } else {
        Ok(None)
    }
}

fn key(nonce: &str) -> String {
    format!("challenge:{nonce}")
}

/// Whole seconds are enough, and the text is easier to read.
fn now() -> OffsetDateTime {
    let now = OffsetDateTime::now_utc().to_offset(UtcOffset::UTC);
    now.replace_nanosecond(0).unwrap_or(now)
}

/// Bytes that nobody can guess, from the generator of the operating system.
fn random<const LENGTH: usize>() -> Result<String, ErrorCode> {
    let mut bytes = [0; LENGTH];
    getrandom::fill(&mut bytes).map_err(|_| ErrorCode::Internal)?;
    Ok(hex::encode(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_text_follows_the_standard_exactly() {
        let challenge = Challenge {
            nonce: "0123456789abcdef0123456789abcdef".to_owned(),
            issued_at: OffsetDateTime::from_unix_timestamp(1_798_459_200).unwrap(),
            expires_at: OffsetDateTime::from_unix_timestamp(1_798_459_500).unwrap(),
        };
        let address = Address::from_str("0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266").unwrap();

        let server = Url::parse("https://api.example.org/").unwrap();
        // The wallet has a test with the same file, because both have to write exactly the same text.
        let expected = include_str!("../tests/sign-in.txt").replace("\r\n", "\n");
        assert_eq!(
            text(&server, address, Purpose::Account, &challenge),
            expected.trim_end()
        );

        let here = Url::parse("http://127.0.0.1:8080/").unwrap();
        assert!(
            text(&here, address, Purpose::Metadata, &challenge).starts_with("127.0.0.1:8080 wants")
        );
    }
}
