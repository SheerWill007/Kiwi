use alloy_primitives::Address;
use axum::{
    extract::FromRequestParts,
    http::{header, request::Parts},
};
use sha2::{Digest, Sha256};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{app::App, error::ErrorCode};

/// Somebody who has signed in.
#[derive(Clone, Copy)]
pub struct Session {
    pub id: Uuid,
    pub user_id: Uuid,
    pub address: Address,
}

/// Somebody who has signed in with an account, so that the indexer looks after it.
pub struct Account {
    pub user_id: Uuid,
    pub address: Address,
    pub followed_since: OffsetDateTime,
}

/// Only this is stored. Whoever reads the database cannot get back to the token.
pub fn hash(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

impl Session {
    /// Finds the session of a token, if it has not ended.
    pub async fn find(app: &App, token: &str) -> Result<Self, ErrorCode> {
        let hash = hash(token);
        let found = sqlx::query!(
            "SELECT s.id, s.user_id, u.address, u.last_seen_on < current_date AS \"is_first_today!\"
             FROM user_sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = $1 AND s.expires_at > now()",
            hash.as_slice()
        )
        .fetch_optional(&app.pool)
        .await?
        .ok_or(ErrorCode::Unauthorized)?;
        if found.is_first_today {
            sqlx::query!(
                "UPDATE users SET last_seen_on = current_date WHERE id = $1",
                found.user_id
            )
            .execute(&app.pool)
            .await?;
        }
        let address =
            Address::try_from(found.address.as_slice()).map_err(|_| ErrorCode::Internal)?;
        Ok(Self {
            id: found.id,
            user_id: found.user_id,
            address,
        })
    }
}

impl FromRequestParts<App> for Session {
    type Rejection = ErrorCode;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self, ErrorCode> {
        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok()?.strip_prefix("Bearer "))
            .ok_or(ErrorCode::Unauthorized)?;
        Self::find(app, token).await
    }
}

impl FromRequestParts<App> for Account {
    type Rejection = ErrorCode;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self, ErrorCode> {
        let Session {
            user_id, address, ..
        } = Session::from_request_parts(parts, app).await?;
        let followed_since = sqlx::query_scalar!(
            "SELECT followed_since FROM accounts WHERE address = $1 AND user_id = $2",
            address.as_slice(),
            user_id
        )
        .fetch_optional(&app.pool)
        .await?
        .ok_or(ErrorCode::NotFound)?;
        Ok(Self {
            user_id,
            address,
            followed_since,
        })
    }
}
