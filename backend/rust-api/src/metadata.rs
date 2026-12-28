//! Names and settings of a wallet for its other devices.
//!
//! The wallet encrypts them before it sends them. The key comes from the recovery phrase, and never gets here. So this
//! server cannot read what it keeps, and does not have to be trusted with it.

use alloy_primitives::hex;
use axum::{Json, extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::{
    app::App,
    auth::record,
    error::{ErrorBody, ErrorCode},
    gate::Body,
    session::Session,
};

/// More than names and settings ever need. The table has the same limit.
const MOST: usize = 262_144;

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Metadata {
    /// Grows with every change.
    pub version: i64,
    /// Encrypted by the wallet, in hexadecimal.
    pub contents: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewMetadata {
    /// The version that this one is based on, or 0 if there is none yet.
    pub based_on: i64,
    /// Encrypted by the wallet, in hexadecimal.
    pub contents: String,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct NewVersion {
    pub version: i64,
}

/// The encrypted names and settings
#[utoipa::path(
    get,
    path = "/metadata",
    operation_id = "getMetadata",
    tag = "metadata",
    security(("token" = [])),
    responses(
        (status = OK, description = "The latest version", body = Metadata),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
        (status = NOT_FOUND, description = "Nothing has been stored yet", body = ErrorBody),
    )
)]
pub async fn get_metadata(
    State(app): State<App>,
    session: Session,
) -> Result<Json<Metadata>, ErrorCode> {
    let found = sqlx::query!(
        "SELECT version, contents FROM wallet_metadata WHERE user_id = $1",
        session.user_id
    )
    .fetch_optional(&app.pool)
    .await?
    .ok_or(ErrorCode::NotFound)?;
    Ok(Json(Metadata {
        version: found.version,
        contents: hex::encode(found.contents),
    }))
}

/// Replace the encrypted names and settings
#[utoipa::path(
    put,
    path = "/metadata",
    operation_id = "setMetadata",
    tag = "metadata",
    security(("token" = [])),
    request_body = NewMetadata,
    responses(
        (status = OK, description = "Stored", body = NewVersion),
        (status = BAD_REQUEST, description = "This is not hexadecimal, or empty", body = ErrorBody),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
        (status = CONFLICT, description = "Another device has stored something since", body = ErrorBody),
        (status = PAYLOAD_TOO_LARGE, description = "More than 256 KiB", body = ErrorBody),
    )
)]
pub async fn set_metadata(
    State(app): State<App>,
    session: Session,
    Body(new): Body<NewMetadata>,
) -> Result<Json<NewVersion>, ErrorCode> {
    let contents = hex::decode(&new.contents).map_err(|_| ErrorCode::InvalidRequest)?;
    if contents.is_empty() {
        return Err(ErrorCode::InvalidRequest);
    }
    if contents.len() > MOST {
        return Err(ErrorCode::TooLarge);
    }
    let mut change = app.pool.begin().await?;
    // Two devices at once: the database lets one of them win, and the other one finds a newer version.
    let version = if new.based_on == 0 {
        sqlx::query_scalar!(
            "INSERT INTO wallet_metadata (user_id, version, contents) VALUES ($1, 1, $2)
             ON CONFLICT DO NOTHING RETURNING version",
            session.user_id,
            contents
        )
        .fetch_optional(&mut *change)
        .await?
    } else {
        sqlx::query_scalar!(
            "UPDATE wallet_metadata SET version = version + 1, contents = $3, updated_at = now()
             WHERE user_id = $1 AND version = $2 RETURNING version",
            session.user_id,
            new.based_on,
            contents
        )
        .fetch_optional(&mut *change)
        .await?
    }
    .ok_or(ErrorCode::Conflict)?;
    record(&mut change, Some(session.user_id), "metadata_changed").await?;
    change.commit().await?;
    Ok(Json(NewVersion { version }))
}

/// Delete the encrypted names and settings
#[utoipa::path(
    delete,
    path = "/metadata",
    operation_id = "deleteMetadata",
    tag = "metadata",
    security(("token" = [])),
    responses(
        (status = NO_CONTENT, description = "Nothing is left"),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
    )
)]
pub async fn delete_metadata(
    State(app): State<App>,
    session: Session,
) -> Result<StatusCode, ErrorCode> {
    sqlx::query!(
        "DELETE FROM wallet_metadata WHERE user_id = $1",
        session.user_id
    )
    .execute(&app.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
