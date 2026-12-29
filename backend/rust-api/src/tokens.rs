//! Tokens that can be found by name. They come from lists that other people keep, so they count as unverified.

use std::time::Duration;

use alloy_primitives::Address;
use axum::{Json, extract::State};
use reqwest::{Client, Url, redirect::Policy};
use serde::Deserialize;
use serde_json::Value;
use sqlx::PgPool;
use utoipa::{IntoParams, ToSchema};

use crate::{
    account::Token,
    app::App,
    error::{ErrorBody, ErrorCode},
    gate::Query,
};

const TIMEOUT: Duration = Duration::from_secs(20);
/// The largest known lists have about a megabyte.
const MAX_LIST: usize = 5_000_000;
const MAX_TOKENS: usize = 20_000;
const MAX_SYMBOL: usize = 11;
const MAX_NAME: usize = 40;
const MAX_LIST_NAME: usize = 40;
const RESULTS: i64 = 20;

#[derive(Deserialize, IntoParams)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[into_params(parameter_in = Query)]
pub struct Search {
    pub chain_id: i64,
    /// The beginning of the symbol, or a part of the name. At least two characters.
    #[param(min_length = 2, max_length = 40)]
    pub text: String,
}

#[derive(serde::Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct FoundToken {
    #[serde(flatten)]
    pub token: Token,
    /// The name of the list that has it. Missing for the tokens on Kiwi's own list.
    pub list: Option<String>,
}

#[derive(serde::Serialize, ToSchema)]
pub struct FoundTokens {
    /// Verified tokens first.
    pub tokens: Vec<FoundToken>,
}

/// Find a token by its name
#[utoipa::path(
    get,
    path = "/tokens",
    operation_id = "findTokens",
    tag = "public",
    params(Search),
    responses(
        (status = OK, description = "Up to 20 tokens", body = FoundTokens),
        (status = BAD_REQUEST, description = "Fewer than two characters", body = ErrorBody),
    )
)]
pub async fn find_tokens(
    State(app): State<App>,
    Query(search): Query<Search>,
) -> Result<Json<FoundTokens>, ErrorCode> {
    let text = search.text.trim();
    if !(2..=40).contains(&text.chars().count()) {
        return Err(ErrorCode::InvalidRequest);
    }
    // These have a meaning in patterns.
    let text = text
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let rows = sqlx::query!(
        "SELECT address, symbol, name, decimals, is_verified, list FROM tokens
         WHERE chain_id = $1 AND (symbol ILIKE $2 || '%' OR name ILIKE '%' || $2 || '%')
         ORDER BY is_verified DESC, symbol ILIKE $2 DESC, length(symbol), symbol, address LIMIT $3",
        search.chain_id,
        text,
        RESULTS
    )
    .fetch_all(&app.pool)
    .await?;
    let tokens = rows
        .into_iter()
        .filter_map(|row| {
            let address = common::database::to_address(&row.address)?.to_checksum(None);
            let (symbol, name) = (row.symbol, row.name);
            let token = Token {
                address,
                symbol,
                name,
                decimals: row.decimals,
                is_verified: row.is_verified,
            };
            Some(FoundToken {
                token,
                list: row.list,
            })
        })
        .collect();
    Ok(Json(FoundTokens { tokens }))
}

/// The usual format of token lists: <https://tokenlists.org>
#[derive(Deserialize)]
struct RawList {
    name: String,
    tokens: Vec<Value>,
}

/// What this server can use of it.
struct List {
    name: String,
    tokens: Vec<Listed>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    chain_id: i64,
    address: Address,
    symbol: String,
    name: String,
    decimals: i16,
}

/// Reads all lists again, and says whether that worked. A list that does not answer, or makes no sense, stays as it
/// was.
pub async fn refresh(pool: &PgPool, lists: &[Url]) -> bool {
    let mut is_complete = true;
    for address in lists {
        let host = address.host_str().unwrap_or_default();
        let Some(list) = load(address).await else {
            tracing::warn!(host, "a list of tokens cannot be read");
            is_complete = false;
            continue;
        };
        match store(pool, &list).await {
            Ok(count) => tracing::info!(host, count, "read a list of tokens"),
            Err(error) => {
                let _ = ErrorCode::from(error);
                is_complete = false;
            }
        }
    }
    is_complete
}

async fn load(address: &Url) -> Option<List> {
    let client = Client::builder()
        .timeout(TIMEOUT)
        .redirect(Policy::limited(3))
        .https_only(true)
        .build()
        .ok()?;
    let mut response = client
        .get(address.clone())
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let mut body = Vec::new();
    while let Some(part) = response.chunk().await.ok()? {
        if body.len() + part.len() > MAX_LIST {
            return None;
        }
        body.extend_from_slice(&part);
    }
    read(&body)
}

fn read(body: &[u8]) -> Option<List> {
    let raw: RawList = serde_json::from_slice(body).ok()?;
    let name = clean(&raw.name, MAX_LIST_NAME);
    // One by one, because lists also have tokens of networks with other addresses, such as Solana.
    let tokens: Vec<_> = raw
        .tokens
        .into_iter()
        .take(MAX_TOKENS)
        .filter_map(|token| serde_json::from_value::<Listed>(token).ok())
        .map(|token| Listed {
            symbol: clean(&token.symbol, MAX_SYMBOL),
            name: clean(&token.name, MAX_NAME),
            ..token
        })
        .filter(|token| !token.symbol.is_empty() && (0..=36).contains(&token.decimals))
        .collect();
    (!name.is_empty() && !tokens.is_empty()).then_some(List { name, tokens })
}

/// Whoever writes a list can put anything into a name. Invisible characters and those that turn the direction of the
/// text around have no place there. Line breaks become spaces, so that the words around them stay apart.
pub fn clean(text: &str, most: usize) -> String {
    let is_hidden = |letter: &char| {
        letter.is_control()
            || matches!(*letter, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
                | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e0fff}')
    };
    let visible: String = text
        .chars()
        .map(|letter| if letter.is_whitespace() { ' ' } else { letter })
        .filter(|letter| !is_hidden(letter))
        .collect();
    visible
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(most)
        .collect()
}

/// Replaces what an earlier version of the same list said. Kiwi's own tokens and other lists stay as they are.
async fn store(pool: &PgPool, list: &List) -> Result<u64, sqlx::Error> {
    let mut change = pool.begin().await?;
    sqlx::query!("DELETE FROM tokens WHERE list = $1", list.name)
        .execute(&mut *change)
        .await?;
    let addresses: Vec<_> = list
        .tokens
        .iter()
        .map(|token| token.address.to_vec())
        .collect();
    let done = sqlx::query!(
        "INSERT INTO tokens (chain_id, address, symbol, name, decimals, is_verified, list)
         SELECT t.chain_id, t.address, t.symbol, t.name, t.decimals, false, $6
         FROM unnest($1::bigint[], $2::bytea[], $3::text[], $4::text[], $5::smallint[])
              AS t (chain_id, address, symbol, name, decimals)
         JOIN networks n ON n.chain_id = t.chain_id
         ON CONFLICT DO NOTHING",
        &list
            .tokens
            .iter()
            .map(|token| token.chain_id)
            .collect::<Vec<_>>(),
        &addresses,
        &list
            .tokens
            .iter()
            .map(|token| token.symbol.clone())
            .collect::<Vec<_>>(),
        &list
            .tokens
            .iter()
            .map(|token| token.name.clone())
            .collect::<Vec<_>>(),
        &list
            .tokens
            .iter()
            .map(|token| token.decimals)
            .collect::<Vec<_>>(),
        list.name
    )
    .execute(&mut *change)
    .await?;
    change.commit().await?;
    Ok(done.rows_affected())
}

#[cfg(test)]
mod tests {
    use common::{database::MIGRATIONS, networks};
    use serde_json::json;

    use super::*;

    fn token(address: &str, symbol: &str) -> serde_json::Value {
        json!({ "chainId": 1, "address": address, "symbol": symbol, "name": format!("{symbol} token"), "decimals": 18,
                "logoURI": "https://example.org/a.svg" })
    }
    const ONE: &str = "0x1111111111111111111111111111111111111111";
    const USDC: &str = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

    #[test]
    fn a_list_is_cleaned_before_anybody_sees_it() {
        let tokens = json!([
            token(ONE, "GO\u{202e}OD"),
            // From Solana. Such a token must not cost us the rest of the list.
            token("5mbK36SZ7J19An8jFochhQS4of8g6BwUjbeCSxBSoWdp", "SOL"),
            { "name": "Nothing else" },
            token(ONE, "\u{200b}"),
            token(ONE, "A VERY LONG SYMBOL")
        ]);
        let body = json!({ "name": " A \nlist\n", "version": { "major": 1 }, "tokens": tokens })
            .to_string();

        let list = read(body.as_bytes()).unwrap();

        assert_eq!(list.name, "A list");
        let symbols: Vec<_> = list
            .tokens
            .iter()
            .map(|token| token.symbol.as_str())
            .collect();
        assert_eq!(symbols, ["GOOD", "A VERY LONG"]);
        for nonsense in [
            "",
            "[]",
            r#"{"name":"x"}"#,
            r#"{"name":"x","tokens":[]}"#,
            r#"{"name":"x","tokens":[1]}"#,
        ] {
            assert!(read(nonsense.as_bytes()).is_none(), "{nonsense}");
        }
    }

    #[tokio::test]
    #[ignore = "asks the server of somebody else"]
    async fn the_usual_list_can_be_read() {
        let config = crate::config::Config::read(|_| None).unwrap();

        for address in &config.token_lists {
            assert!(
                load(address).await.unwrap().tokens.len() > 1000,
                "{address}"
            );
        }
    }

    #[sqlx::test(migrator = "MIGRATIONS")]
    async fn a_list_cannot_change_what_kiwi_says(pool: PgPool) {
        common::database::fill_in(&pool, &networks::known())
            .await
            .unwrap();
        let mut elsewhere = token(ONE, "FAR");
        elsewhere["chainId"] = json!(999);
        let body =
            json!({ "name": "L", "tokens": [token(USDC, "FAKE"), token(ONE, "NEW"), elsewhere] })
                .to_string();
        let list = read(body.as_bytes()).unwrap();

        assert_eq!(store(&pool, &list).await.unwrap(), 1);
        // A second time, as every day.
        assert_eq!(store(&pool, &list).await.unwrap(), 1);

        let symbols = sqlx::query!(
            "SELECT symbol, is_verified, list FROM tokens WHERE symbol IN ('FAKE', 'NEW', 'FAR')"
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(symbols.len(), 1);
        assert_eq!(
            (symbols[0].is_verified, symbols[0].list.as_deref()),
            (false, Some("L"))
        );
    }
}
