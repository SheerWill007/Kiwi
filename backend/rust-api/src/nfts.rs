//! The NFTs of the account that signed in, and their pictures.
//!
//! The list is what the provider believes. Whether somebody really owns an NFT, the wallet asks the contract itself.

use std::time::Duration;

use alloy_primitives::{Address, U256};
use axum::{
    Json,
    extract::State,
    http::header,
    response::{IntoResponse, Response},
};
use common::database::{to_address, to_amount, to_decimal};
use serde::{Deserialize, Serialize};
use sqlx::types::Json as Stored;
use tokio::{sync::Semaphore, task::spawn_blocking};
use utoipa::{IntoParams, ToSchema};

use crate::{
    app::App,
    error::{ErrorBody, ErrorCode},
    gate::{Client, Path, Query, allow},
    nft_provider::{Found, Provider, Standard, Trait, is_page},
    pictures::{self, LARGE, SMALL},
    session::Account,
};

/// Whoever opens the same list again after this time gets a new one.
const FRESH: Duration = Duration::from_mins(2);
/// How often one client may cause a question to the provider in a minute. Its free plan has an end.
const QUESTIONS: u64 = 30;
/// Far more than anybody looks at. The oldest go first.
const MOST_STORED: i64 = 2000;
/// The same as in the table.
const MAX_PICTURE: usize = 100_000;

/// How many pictures are loaded and drawn at the same time. Drawing takes much more memory.
pub struct Workshop {
    loading: Semaphore,
    drawing: Semaphore,
}

impl Default for Workshop {
    fn default() -> Self {
        Self {
            loading: Semaphore::new(6),
            drawing: Semaphore::new(2),
        }
    }
}

/// An NFT, in the words of whoever made it. They can write anything.
#[derive(Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Nft {
    pub contract: String,
    /// A whole number with up to 78 digits.
    pub id: String,
    pub standard: Standard,
    pub collection: String,
    pub name: String,
    pub description: String,
    pub traits: Vec<Trait>,
    /// Whether a marketplace has approved the collection. Most others are advertising or traps.
    pub is_known: bool,
    pub has_picture: bool,
}

#[derive(Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct NftPage {
    pub nfts: Vec<Nft>,
    /// To be sent as `page` to get the next ones. Missing if there are none.
    pub next: Option<String>,
    /// Whether this is from now. Otherwise the provider does not answer, and this is what it said earlier.
    pub is_current: bool,
}

#[derive(Deserialize, IntoParams)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[into_params(parameter_in = Query)]
pub struct Which {
    pub chain_id: i64,
    pub page: Option<String>,
}

/// The NFTs of the account
#[utoipa::path(
    get,
    path = "/account/nfts",
    operation_id = "getNfts",
    tag = "account",
    security(("token" = [])),
    params(Which),
    responses(
        (status = OK, description = "Up to 100 NFTs on one network", body = NftPage),
        (status = BAD_REQUEST, description = "A page that cannot exist", body = ErrorBody),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
        (status = NOT_FOUND, description = "This server does not look for NFTs there", body = ErrorBody),
        (status = SERVICE_UNAVAILABLE, description = "The provider does not answer", body = ErrorBody),
    )
)]
pub async fn get_nfts(
    State(app): State<App>,
    account: Account,
    client: Client,
    Query(which): Query<Which>,
) -> Result<Json<NftPage>, ErrorCode> {
    let chain_id = which.chain_id;
    app.place(chain_id)?;
    let provider = app
        .nft_provider
        .as_ref()
        .filter(|_| Provider::knows(chain_id))
        .ok_or(ErrorCode::NotFound)?;
    let page = which.page.as_deref();
    if page.is_some_and(|page| !is_page(page)) {
        return Err(ErrorCode::InvalidRequest);
    }
    // Without the address, because this is not deleted when somebody leaves. It only runs out.
    let name = format!(
        "nfts:{}:{chain_id}:{}",
        account.user_id,
        page.unwrap_or_default()
    );
    if let Some(known) = app.cache.load(&name).await? {
        return Ok(Json(known));
    }
    allow(&app, "nfts", client.0, QUESTIONS).await?;
    let Some(found) = provider.owned_by(chain_id, account.address, page).await else {
        // Better than nothing, but only for the beginning of the list.
        return match remembered(&app, account.address, chain_id).await? {
            nfts if page.is_none() && !nfts.is_empty() => Ok(Json(NftPage {
                nfts,
                next: None,
                is_current: false,
            })),
            _ => Err(ErrorCode::Unavailable),
        };
    };
    store(&app, account.address, chain_id, &found.nfts).await?;
    let page = NftPage {
        nfts: found.nfts.into_iter().map(view).collect(),
        next: found.next,
        is_current: true,
    };
    app.cache.store(&name, &page, FRESH).await?;
    Ok(Json(page))
}

fn view(nft: Found) -> Nft {
    Nft {
        contract: nft.contract.to_checksum(None),
        id: nft.id.to_string(),
        standard: nft.standard,
        collection: nft.collection,
        name: nft.name,
        description: nft.description,
        traits: nft.traits,
        is_known: nft.is_known,
        has_picture: nft.small_copy.is_some(),
    }
}

async fn store(
    app: &App,
    account: Address,
    chain_id: i64,
    nfts: &[Found],
) -> Result<(), sqlx::Error> {
    let mut change = app.pool.begin().await?;
    for nft in nfts {
        sqlx::query!(
            "INSERT INTO nft_metadata (account, chain_id, contract, item, standard, collection, name, description, traits,
                                       is_known, small_copy, large_copy)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             ON CONFLICT (account, chain_id, contract, item) DO UPDATE
             SET standard = excluded.standard, collection = excluded.collection, name = excluded.name,
                 description = excluded.description, traits = excluded.traits, is_known = excluded.is_known,
                 small_copy = excluded.small_copy, large_copy = excluded.large_copy, seen_at = now(),
                 -- Another copy is another picture.
                 picture = CASE WHEN nft_metadata.small_copy = excluded.small_copy THEN nft_metadata.picture END",
            account.as_slice(),
            chain_id,
            nft.contract.as_slice(),
            to_decimal(nft.id),
            nft.standard.name(),
            nft.collection,
            nft.name,
            nft.description,
            Stored(&nft.traits) as _,
            nft.is_known,
            nft.small_copy,
            nft.large_copy
        )
        .execute(&mut *change)
        .await?;
    }
    sqlx::query!(
        "DELETE FROM nft_metadata WHERE account = $1 AND seen_at < (
             SELECT seen_at FROM nft_metadata WHERE account = $1 ORDER BY seen_at DESC OFFSET $2 LIMIT 1
         )",
        account.as_slice(),
        MOST_STORED
    )
    .execute(&mut *change)
    .await?;
    change.commit().await
}

/// What the provider said earlier, the latest first.
async fn remembered(app: &App, account: Address, chain_id: i64) -> Result<Vec<Nft>, ErrorCode> {
    let rows = sqlx::query!(
        r#"SELECT contract, item, standard, collection, name, description, traits AS "traits: Stored<Vec<Trait>>",
                  is_known, small_copy IS NOT NULL AS "has_picture!"
           FROM nft_metadata WHERE account = $1 AND chain_id = $2 ORDER BY seen_at DESC, contract, item LIMIT 100"#,
        account.as_slice(),
        chain_id
    )
    .fetch_all(&app.pool)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|row| {
            Some(Nft {
                contract: to_address(&row.contract)?.to_checksum(None),
                id: to_amount(&row.item)?.to_string(),
                standard: if row.standard == Standard::Erc721.name() {
                    Standard::Erc721
                } else {
                    Standard::Erc1155
                },
                collection: row.collection,
                name: row.name,
                description: row.description,
                traits: row.traits.0,
                is_known: row.is_known,
                has_picture: row.has_picture,
            })
        })
        .collect())
}

#[derive(Deserialize, IntoParams)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[into_params(parameter_in = Query)]
pub struct Size {
    /// 640 pixels instead of 256.
    #[serde(default)]
    pub is_large: bool,
}

/// The picture of an NFT, drawn again
#[utoipa::path(
    get,
    path = "/account/nfts/{chainId}/{contract}/{id}/picture",
    operation_id = "getNftPicture",
    tag = "account",
    security(("token" = [])),
    params(
        ("chainId" = i64, Path),
        ("contract" = String, Path),
        ("id" = String, Path),
        Size
    ),
    responses(
        (status = OK, description = "Only pixels, always as a JPEG", content_type = "image/jpeg", body = Vec<u8>),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
        (status = NOT_FOUND, description = "It has no picture, or none that can be shown", body = ErrorBody),
        (status = SERVICE_UNAVAILABLE, description = "The provider does not answer", body = ErrorBody),
    )
)]
pub async fn get_nft_picture(
    State(app): State<App>,
    account: Account,
    Path((chain_id, contract, id)): Path<(i64, String, String)>,
    Query(size): Query<Size>,
) -> Result<Response, ErrorCode> {
    let provider = app.nft_provider.as_ref().ok_or(ErrorCode::NotFound)?;
    let contract: Address = contract.parse().map_err(|_| ErrorCode::NotFound)?;
    let id: U256 = id.parse().map_err(|_| ErrorCode::NotFound)?;
    // Where the picture is comes from the table. Nobody can make this server load something else.
    let row = sqlx::query!(
        "SELECT small_copy, large_copy, picture FROM nft_metadata
         WHERE account = $1 AND chain_id = $2 AND contract = $3 AND item = $4",
        account.address.as_slice(),
        chain_id,
        contract.as_slice(),
        to_decimal(id)
    )
    .fetch_optional(&app.pool)
    .await?
    .ok_or(ErrorCode::NotFound)?;

    if size.is_large {
        let copy = row.large_copy.ok_or(ErrorCode::NotFound)?;
        return draw(&app, provider, &copy, LARGE).await.map(answer);
    }
    if let Some(picture) = row.picture {
        return Ok(answer(picture));
    }
    let copy = row.small_copy.ok_or(ErrorCode::NotFound)?;
    let picture = draw(&app, provider, &copy, SMALL).await?;
    if picture.len() <= MAX_PICTURE {
        sqlx::query!(
            "UPDATE nft_metadata SET picture = $5
             WHERE account = $1 AND chain_id = $2 AND contract = $3 AND item = $4 AND small_copy = $6",
            account.address.as_slice(),
            chain_id,
            contract.as_slice(),
            to_decimal(id),
            picture,
            copy
        )
        .execute(&app.pool)
        .await?;
    }
    Ok(answer(picture))
}

fn answer(picture: Vec<u8>) -> Response {
    ([(header::CONTENT_TYPE, "image/jpeg")], picture).into_response()
}

async fn draw(app: &App, provider: &Provider, copy: &str, most: u32) -> Result<Vec<u8>, ErrorCode> {
    let _loading = app.workshop.loading.acquire().await;
    let file = provider.copy(copy).await.ok_or(ErrorCode::Unavailable)?;
    let _drawing = app.workshop.drawing.acquire().await;
    spawn_blocking(move || pictures::redraw(&file, most))
        .await
        .map_err(|_| ErrorCode::Internal)?
        .ok_or(ErrorCode::NotFound)
}
