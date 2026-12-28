use alloy_primitives::{Address, U256};
use axum::{Json, extract::State};
use common::contracts::{Erc20, MULTICALL, Multicall3, Question, read, read_many};
use serde::Serialize;
use utoipa::ToSchema;

use crate::{
    app::{App, Place},
    error::{ErrorBody, ErrorCode},
    prices::{self, Price},
    session::Account,
};

/// Every currency that Kiwi knows has this many digits.
const NATIVE_DECIMALS: u8 = 18;

/// Something that the account owns.
#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Holding {
    pub chain_id: i64,
    /// Missing for the currency of the network.
    pub token: Option<String>,
    pub symbol: String,
    pub decimals: u8,
    /// A whole number in the smallest unit.
    pub amount: String,
    /// In US dollars. Missing if the price is not known.
    pub usd: Option<String>,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Portfolio {
    /// The verified tokens and currencies that the account owns, on all networks.
    pub holdings: Vec<Holding>,
    /// The value of everything with a known price, in US dollars.
    pub total_usd: String,
    /// Whether something is missing in the total, because its price is not known or a network does not answer.
    pub is_complete: bool,
    /// Networks that do not answer right now.
    pub unreachable: Vec<i64>,
}

/// What the account owns on all networks, and what it is worth
#[utoipa::path(
    get,
    path = "/account/portfolio",
    operation_id = "getPortfolio",
    tag = "account",
    security(("token" = [])),
    responses(
        (status = OK, description = "Currencies and verified tokens", body = Portfolio),
        (status = UNAUTHORIZED, description = "Not signed in", body = ErrorBody),
    )
)]
pub async fn get_portfolio(
    State(app): State<App>,
    account: Account,
) -> Result<Json<Portfolio>, ErrorCode> {
    // Without prices, the amounts are still worth showing.
    let prices = prices::current(&app)
        .await
        .map_or_default(|prices| prices.prices);
    let address = account.address;
    let places = app
        .places
        .iter()
        .map(|place| async move { (place, amounts(place, address).await) });
    let found = futures_util::future::join_all(places).await;

    let mut portfolio = Portfolio {
        holdings: Vec::new(),
        total_usd: String::new(),
        is_complete: true,
        unreachable: Vec::new(),
    };
    let mut total = U256::ZERO;
    for (place, amounts) in found {
        let Some(amounts) = amounts else {
            portfolio.unreachable.push(place.network.chain_id);
            // Test money does not count, so its absence changes nothing.
            portfolio.is_complete &= place.network.is_test;
            continue;
        };
        for (token, symbol, decimals, amount) in amounts {
            let price = find(&prices, place.network.chain_id, token.as_deref());
            let value = price.and_then(|price| prices::value(amount, decimals, &price.usd));
            total = total.saturating_add(value.unwrap_or_default());
            portfolio.is_complete &= value.is_some() || place.network.is_test;
            portfolio.holdings.push(Holding {
                chain_id: place.network.chain_id,
                token,
                symbol,
                decimals,
                amount: amount.to_string(),
                usd: value.map(prices::write_value),
            });
        }
    }
    portfolio.total_usd = prices::write_value(total);
    Ok(Json(portfolio))
}

fn find<'a>(prices: &'a [Price], chain_id: i64, token: Option<&str>) -> Option<&'a Price> {
    prices
        .iter()
        .find(|price| price.chain_id == chain_id && price.token.as_deref() == token)
}

type Amount = (Option<String>, String, u8, U256);

/// Everything above zero, or nothing if the network does not answer.
async fn amounts(place: &Place, account: Address) -> Option<Vec<Amount>> {
    let network = &place.network;
    let native = Question::new(MULTICALL, &Multicall3::getEthBalanceCall { account });
    let tokens = network
        .tokens
        .iter()
        .map(|token| Question::new(token.address, &Erc20::balanceOfCall { account }));
    let answers = read_many(
        &place.node,
        std::iter::once(native).chain(tokens).collect(),
        None,
    )
    .await
    .ok()?;
    let (native, tokens) = answers.split_first()?;
    let native = read::<Multicall3::getEthBalanceCall>(native.as_ref())?;
    let native = std::iter::once((None, network.symbol.clone(), NATIVE_DECIMALS, native));
    let tokens = network.tokens.iter().zip(tokens).map(|(token, answer)| {
        let amount = read::<Erc20::balanceOfCall>(answer.as_ref()).unwrap_or_default();
        (
            Some(token.address.to_checksum(None)),
            token.symbol.clone(),
            token.decimals,
            amount,
        )
    });
    Some(
        native
            .chain(tokens)
            .filter(|(.., amount)| !amount.is_zero())
            .collect(),
    )
}
