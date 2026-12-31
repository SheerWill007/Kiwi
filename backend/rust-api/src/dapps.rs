//! Which websites and apps a wallet is connected with, so that its other devices can show that.
//!
//! Each device has its own list, encrypted by the wallet like its names and settings. This server does not learn what
//! somebody uses, only how many devices there are and when one of them has written.

use alloy_primitives::hex;
use axum::{Json, extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    app::App,
    error::{ErrorBody, ErrorCode},
    gate::{Body, Path},
    metadata::NewVersion,
    session::Session,
};

/// More than a hundred connections ever need. The table has the same limit.
const MOST: usize = 65_536;
/// Nobody has more devices in use. The one that has been silent for the longest time makes room.
const MOST_DEVICES: i64 = 20;

/// The list of one device
#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeviceList {
    pub device: Uuid,
    /// Grows with every change.
    pub version: i64,
    /// Encrypted by the wallet, in hexadecimal.
    pub contents: String,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeviceLists {
    /// The latest first.
    pub lists: Vec<DeviceList>,
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewDeviceList {
    /// The version that this one is based on, or 0 if there is none yet.
    pub based_on: i64,
    /// Encrypted by the wallet, in hexadecimal.
    pub contents: String,
}

/// The encrypted connections of every device
#[utoipa::path(
    get,
    path = "/connected-dapps",
    operation_id = "getConnectedDapps",
    tag = "metadata",
    security(("token" = [])),
    responses(
        (status = OK, description = "One list for each device", body = DeviceLists),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
    )
)]
pub async fn get_connected_dapps(
    State(app): State<App>,
    session: Session,
) -> Result<Json<DeviceLists>, ErrorCode> {
    let found = sqlx::query!(
        "SELECT device, version, contents, updated_at FROM connected_dapps
         WHERE user_id = $1 ORDER BY updated_at DESC, device",
        session.user_id
    )
    .fetch_all(&app.pool)
    .await?;
    let lists = found
        .into_iter()
        .map(|row| DeviceList {
            device: row.device,
            version: row.version,
            contents: hex::encode(row.contents),
            updated_at: row.updated_at,
        })
        .collect();
    Ok(Json(DeviceLists { lists }))
}

/// Replace the encrypted connections of a device
#[utoipa::path(
    put,
    path = "/connected-dapps/{device}",
    operation_id = "setConnectedDapps",
    tag = "metadata",
    security(("token" = [])),
    params(("device" = Uuid, Path, description = "Made up by the device")),
    request_body = NewDeviceList,
    responses(
        (status = OK, description = "Stored", body = NewVersion),
        (status = BAD_REQUEST, description = "This is not hexadecimal, or empty", body = ErrorBody),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
        (status = NOT_FOUND, description = "No device has such a name", body = ErrorBody),
        (status = CONFLICT, description = "This is not based on the latest version", body = ErrorBody),
        (status = PAYLOAD_TOO_LARGE, description = "More than 64 KiB", body = ErrorBody),
    )
)]
pub async fn set_connected_dapps(
    State(app): State<App>,
    session: Session,
    Path(device): Path<Uuid>,
    Body(new): Body<NewDeviceList>,
) -> Result<Json<NewVersion>, ErrorCode> {
    let contents = hex::decode(&new.contents).map_err(|_| ErrorCode::InvalidRequest)?;
    if contents.is_empty() {
        return Err(ErrorCode::InvalidRequest);
    }
    if contents.len() > MOST {
        return Err(ErrorCode::TooLarge);
    }
    let mut change = app.pool.begin().await?;
    let version = if new.based_on == 0 {
        sqlx::query_scalar!(
            "INSERT INTO connected_dapps (user_id, device, version, contents) VALUES ($1, $2, 1, $3)
             ON CONFLICT DO NOTHING RETURNING version",
            session.user_id,
            device,
            contents
        )
        .fetch_optional(&mut *change)
        .await?
    } else {
        sqlx::query_scalar!(
            "UPDATE connected_dapps SET version = version + 1, contents = $4, updated_at = now()
             WHERE user_id = $1 AND device = $2 AND version = $3 RETURNING version",
            session.user_id,
            device,
            new.based_on,
            contents
        )
        .fetch_optional(&mut *change)
        .await?
    }
    .ok_or(ErrorCode::Conflict)?;
    sqlx::query!(
        "DELETE FROM connected_dapps WHERE user_id = $1 AND device IN (
             SELECT device FROM connected_dapps WHERE user_id = $1 AND device <> $2
             ORDER BY updated_at DESC, device OFFSET $3
         )",
        session.user_id,
        device,
        MOST_DEVICES - 1
    )
    .execute(&mut *change)
    .await?;
    change.commit().await?;
    Ok(Json(NewVersion { version }))
}

/// Delete the encrypted connections of a device
#[utoipa::path(
    delete,
    path = "/connected-dapps/{device}",
    operation_id = "deleteConnectedDapps",
    tag = "metadata",
    security(("token" = [])),
    params(("device" = Uuid, Path, description = "Made up by the device")),
    responses(
        (status = NO_CONTENT, description = "Nothing is left"),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
        (status = NOT_FOUND, description = "No device has such a name", body = ErrorBody),
    )
)]
pub async fn delete_connected_dapps(
    State(app): State<App>,
    session: Session,
    Path(device): Path<Uuid>,
) -> Result<StatusCode, ErrorCode> {
    sqlx::query!(
        "DELETE FROM connected_dapps WHERE user_id = $1 AND device = $2",
        session.user_id,
        device
    )
    .execute(&app.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
