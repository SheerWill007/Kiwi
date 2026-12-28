//! What anybody may ask, without signing in.

use std::time::Duration;

use axum::{Json, extract::State};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::OffsetDateTime;
use utoipa::ToSchema;

use crate::{
    app::App,
    error::{ErrorBody, ErrorCode},
    gate::{Body, Path},
};

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct NetworkStatus {
    pub chain_id: i64,
    /// When the indexer last looked. Missing if it never did.
    #[serde(with = "time::serde::rfc3339::option")]
    pub indexed_at: Option<OffsetDateTime>,
    /// Since when no payment is missing.
    #[serde(with = "time::serde::rfc3339::option")]
    pub complete_since: Option<OffsetDateTime>,
}

#[derive(Serialize, ToSchema)]
pub struct Networks {
    pub networks: Vec<NetworkStatus>,
}

/// The networks that this server looks after
#[utoipa::path(
    get,
    path = "/networks",
    operation_id = "getNetworks",
    tag = "public",
    responses((status = OK, description = "Each network, and how current it is", body = Networks))
)]
pub async fn get_networks(State(app): State<App>) -> Result<Json<Networks>, ErrorCode> {
    let served: Vec<i64> = app
        .places
        .iter()
        .map(|place| place.network.chain_id)
        .collect();
    let networks = sqlx::query_as!(
        NetworkStatus,
        "SELECT chain_id, indexed_at, complete_since FROM networks WHERE chain_id = ANY($1) ORDER BY chain_id",
        &served
    )
    .fetch_all(&app.pool)
    .await?;
    Ok(Json(Networks { networks }))
}

/// A question to a node, as in JSON-RPC.
#[derive(Deserialize, ToSchema)]
pub struct Question {
    #[schema(value_type = Object)]
    id: Value,
    method: String,
    #[serde(default)]
    #[schema(value_type = Vec<Object>)]
    params: Vec<Value>,
}

/// What the wallet asks nodes, and how long an answer stays useful for everybody. Nothing else is forwarded, so this
/// is no free node for others, and no way to things that only the operator may do.
fn lifetime(method: &str) -> Option<Duration> {
    let seconds = match method {
        "eth_blockNumber" | "eth_feeHistory" | "eth_gasPrice" | "eth_maxPriorityFeePerGas" => 3,
        "eth_call"
        | "eth_estimateGas"
        | "eth_getBalance"
        | "eth_getBlockByNumber"
        | "eth_getCode"
        | "eth_getTransactionByHash"
        | "eth_getTransactionCount"
        | "eth_getTransactionReceipt"
        | "eth_sendRawTransaction"
        | "eth_simulateV1" => 0,
        _ => return None,
    };
    Some(Duration::from_secs(seconds))
}

/// Ask a node of this server
///
/// The answer has the format of JSON-RPC. This works only if the operator has switched it on.
#[utoipa::path(
    post,
    path = "/rpc/{chain_id}",
    operation_id = "askNode",
    tag = "public",
    params(("chain_id" = i64, Path, description = "The network")),
    request_body = Question,
    responses(
        (status = OK, description = "The answer of the node", body = Object),
        (status = BAD_REQUEST, description = "A question that the wallet never asks", body = ErrorBody),
        (status = NOT_FOUND, description = "Switched off, or an unknown network", body = ErrorBody),
        (status = SERVICE_UNAVAILABLE, description = "No node answers", body = ErrorBody),
    )
)]
pub async fn ask_node(
    State(app): State<App>,
    Path(chain_id): Path<i64>,
    Body(question): Body<Question>,
) -> Result<Json<Value>, ErrorCode> {
    if !app.config.forwards_questions {
        return Err(ErrorCode::NotFound);
    }
    let place = app.place(chain_id)?;
    let reply = |part: &str, value: Value| {
        Json(json!({ "jsonrpc": "2.0", "id": question.id, part: value }))
    };
    if question.method == "eth_chainId" {
        return Ok(reply("result", json!(format!("{chain_id:#x}"))));
    }
    let lifetime = lifetime(&question.method).ok_or(ErrorCode::InvalidRequest)?;
    let key = format!(
        "rpc:{chain_id}:{}:{}",
        question.method,
        json!(question.params)
    );
    if !lifetime.is_zero()
        && let Some(known) = app.cache.load(&key).await?
    {
        return Ok(reply("result", known));
    }
    match place
        .node
        .forward(&question.method, &question.params)
        .await?
    {
        Ok(result) => {
            if !lifetime.is_zero() {
                app.cache.store(&key, &result, lifetime).await?;
            }
            Ok(reply("result", result))
        }
        Err(error) => Ok(reply("error", error)),
    }
}
