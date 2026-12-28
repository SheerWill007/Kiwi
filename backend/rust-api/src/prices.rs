//! Prices from Chainlink. Its feeds are contracts on the blockchain, so reading them needs no key and no other
//! company than the nodes that are asked anyway. What has no feed has no price: nothing here is a guess.

use std::time::Duration;

use alloy_primitives::{Address, I256, U256, address};
use axum::{Json, extract::State};
use common::{
    contracts::{PriceFeed, Question, read, read_many},
    networks::Network,
};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::ToSchema;

use crate::{
    app::App,
    error::{ErrorBody, ErrorCode},
};

/// Prices have this many digits after the dot.
const DECIMALS: usize = 8;
const FRESH: Duration = Duration::from_mins(1);
/// A feed may be a little late.
const GRACE: i64 = 30 * 60;

/// What a price is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Asset {
    Arb,
    Bnb,
    Btc,
    CbBtc,
    Dai,
    Eth,
    Link,
    Op,
    Pol,
    Uni,
    Usdc,
    Usds,
    Usdt,
    /// The price of WBTC in BTC, because there is no feed in dollars on Ethereum.
    WbtcInBtc,
}

struct Feed {
    asset: Asset,
    chain_id: i64,
    contract: Address,
    /// Chainlink promises a new price after at most this many seconds.
    heartbeat: i64,
}

const HOUR: i64 = 3600;
const DAY: i64 = 24 * HOUR;

/// Compared with <https://data.chain.link> on 28 December 2026. A test in `tests/public.rs` reads all of them. It asks
/// real nodes, so it only runs with `cargo test -- --ignored`.
const FEEDS: [Feed; 14] = [
    feed(
        Asset::Eth,
        1,
        address!("5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"),
        HOUR,
    ),
    feed(
        Asset::Btc,
        1,
        address!("F4030086522a5bEEa4988F8cA5B36dbC97BeE88c"),
        HOUR,
    ),
    feed(
        Asset::WbtcInBtc,
        1,
        address!("fdFD9C85aD200c506Cf9e21F1FD8dd01932FBB23"),
        DAY,
    ),
    feed(
        Asset::CbBtc,
        1,
        address!("2665701293fCbEB223D11A08D826563EDcCE423A"),
        DAY,
    ),
    feed(
        Asset::Usdc,
        1,
        address!("8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6"),
        23 * HOUR,
    ),
    feed(
        Asset::Usdt,
        1,
        address!("3E7d1eAB13ad0104d2750B8863b489D65364e32D"),
        DAY,
    ),
    feed(
        Asset::Dai,
        1,
        address!("Aed0c38402a5d19df6E4c03F4E2DceD6e29c1ee9"),
        HOUR,
    ),
    feed(
        Asset::Usds,
        1,
        address!("fF30586cD0F29eD462364C7e81375FC0C71219b1"),
        23 * HOUR,
    ),
    feed(
        Asset::Link,
        1,
        address!("2c1d072e956AFFC0D435Cb7AC38EF18d24d9127c"),
        HOUR,
    ),
    feed(
        Asset::Uni,
        1,
        address!("553303d460EE0afB37EdFf9bE42922D8FF63220e"),
        HOUR,
    ),
    feed(
        Asset::Bnb,
        1,
        address!("14e613AC84a31f709eadbdF89C6CC390fDc9540A"),
        DAY,
    ),
    feed(
        Asset::Arb,
        1,
        address!("31697852a68433DbCc2Ff612c516d69E3D9bd08F"),
        DAY,
    ),
    feed(
        Asset::Op,
        10,
        address!("0D276FC14719f9292D5C1eA2198673d1f4269246"),
        HOUR / 3,
    ),
    feed(
        Asset::Pol,
        137,
        address!("AB594600376Ec9fD91F8e885dADF0CE036862dE0"),
        60,
    ),
];

const fn feed(asset: Asset, chain_id: i64, contract: Address, heartbeat: i64) -> Feed {
    Feed {
        asset,
        chain_id,
        contract,
        heartbeat,
    }
}

/// What a verified token or currency is worth the same as. Wrapped and bridged ones can be exchanged one to one.
fn asset_of(symbol: &str) -> Option<Asset> {
    Some(match symbol {
        "ARB" => Asset::Arb,
        "BNB" | "WBNB" => Asset::Bnb,
        "BTCB" => Asset::Btc,
        "cbBTC" => Asset::CbBtc,
        "DAI" => Asset::Dai,
        "ETH" | "WETH" => Asset::Eth,
        "LINK" => Asset::Link,
        "OP" => Asset::Op,
        "POL" | "WPOL" => Asset::Pol,
        "UNI" => Asset::Uni,
        "USDC" | "USDC.e" => Asset::Usdc,
        "USDS" => Asset::Usds,
        "USDT" | "USDT0" => Asset::Usdt,
        "WBTC" => Asset::WbtcInBtc,
        _ => return None,
    })
}

/// What one whole unit of something is worth.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Price {
    pub chain_id: i64,
    /// Missing for the currency of the network.
    pub token: Option<String>,
    /// A decimal number of US dollars.
    pub usd: String,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct Prices {
    /// Whatever is missing here has no known price.
    pub prices: Vec<Price>,
}

/// Prices of all currencies and tokens on Kiwi's list
#[utoipa::path(
    get,
    path = "/prices",
    operation_id = "getPrices",
    tag = "public",
    responses(
        (status = OK, description = "Prices in US dollars, not older than their source allows", body = Prices),
        (status = SERVICE_UNAVAILABLE, description = "No price can be read right now", body = ErrorBody),
    )
)]
pub async fn get_prices(State(app): State<App>) -> Result<Json<Prices>, ErrorCode> {
    Ok(Json(current(&app).await?))
}

/// All prices, at most a minute old.
pub async fn current(app: &App) -> Result<Prices, ErrorCode> {
    if let Some(prices) = app.cache.load("prices").await? {
        return Ok(prices);
    }
    let _guard = app.price_reader.lock().await;
    // Somebody else may have read them while this one was waiting.
    if let Some(prices) = app.cache.load("prices").await? {
        return Ok(prices);
    }
    let known = read_feeds(app).await?;
    let networks = app.places.iter().map(|place| &place.network);
    let prices = Prices {
        prices: networks
            .flat_map(|network| prices_on(network, &known))
            .collect(),
    };
    app.cache.store("prices", &prices, FRESH).await?;
    Ok(prices)
}

/// A price with [`DECIMALS`] digits after the dot, and when it was made.
type Known = (Asset, U256, OffsetDateTime);

async fn read_feeds(app: &App) -> Result<Vec<Known>, ErrorCode> {
    let (mut known, mut problem) = (Vec::new(), None);
    let now = OffsetDateTime::now_utc().unix_timestamp();
    for chain_id in [1, 10, 137] {
        let Ok(place) = app.place(chain_id) else {
            continue;
        };
        let feeds: Vec<_> = FEEDS
            .iter()
            .filter(|feed| feed.chain_id == chain_id)
            .collect();
        let questions = feeds
            .iter()
            .map(|feed| Question::new(feed.contract, &PriceFeed::latestRoundDataCall {}));
        match read_many(&place.node, questions.collect(), None).await {
            Ok(answers) => known.extend(feeds.iter().zip(&answers).filter_map(|(feed, answer)| {
                let round = read::<PriceFeed::latestRoundDataCall>(answer.as_ref())?;
                check(feed, round.answer, round.updatedAt, now)
            })),
            Err(error) => problem = Some(error),
        }
    }
    match problem {
        Some(error) if known.is_empty() => Err(error.into()),
        _ => Ok(known),
    }
}

/// Refuses a price that is not positive or too old.
fn check(feed: &Feed, answer: I256, updated_at: U256, now: i64) -> Option<Known> {
    let price = U256::try_from(answer)
        .ok()
        .filter(|price| !price.is_zero())?;
    let updated_at = i64::try_from(updated_at).ok()?;
    let is_fresh = updated_at <= now + GRACE && now - updated_at <= feed.heartbeat + GRACE;
    is_fresh.then_some((
        feed.asset,
        price,
        OffsetDateTime::from_unix_timestamp(updated_at).ok()?,
    ))
}

fn prices_on(network: &Network, known: &[Known]) -> Vec<Price> {
    // Money on a test network is worth nothing, whatever it is called.
    if network.is_test {
        return Vec::new();
    }
    let native = std::iter::once((None, network.symbol.as_str()));
    let tokens = network
        .tokens
        .iter()
        .map(|token| (Some(token.address.to_checksum(None)), token.symbol.as_str()));
    native
        .chain(tokens)
        .filter_map(|(token, symbol)| {
            let (price, updated_at) = price_of(asset_of(symbol)?, known)?;
            Some(Price {
                chain_id: network.chain_id,
                token,
                usd: write(price),
                updated_at,
            })
        })
        .collect()
}

fn price_of(asset: Asset, known: &[Known]) -> Option<(U256, OffsetDateTime)> {
    let find = |wanted| {
        known
            .iter()
            .find(|(asset, ..)| *asset == wanted)
            .map(|(_, price, at)| (*price, *at))
    };
    let (price, updated_at) = find(asset)?;
    if asset != Asset::WbtcInBtc {
        return Some((price, updated_at));
    }
    let (bitcoin, bitcoin_at) = find(Asset::Btc)?;
    Some((
        price.checked_mul(bitcoin)? / U256::from(10).pow(U256::from(DECIMALS)),
        updated_at.min(bitcoin_at),
    ))
}

fn write(price: U256) -> String {
    let digits = format!("{price:0>width$}", width = DECIMALS + 1);
    let (whole, fraction) = digits.split_at(digits.len() - DECIMALS);
    format!("{whole}.{fraction}")
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_owned()
}

/// The value of an amount in US dollars, with [`DECIMALS`] digits after the dot. The price is one from [`Price`].
pub fn value(amount: U256, decimals: u8, price: &str) -> Option<U256> {
    let (whole, fraction) = price.split_once('.').unwrap_or((price, ""));
    let price: U256 = format!("{whole}{fraction:0<DECIMALS$}").parse().ok()?;
    Some(amount.checked_mul(price)? / U256::from(10).checked_pow(U256::from(decimals))?)
}

/// A sum of such values, in dollars and cents.
pub fn write_value(value: U256) -> String {
    let cents = value / U256::from(10).pow(U256::from(DECIMALS - 2));
    format!(
        "{}.{:0>2}",
        cents / U256::from(100),
        (cents % U256::from(100)).to_string()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_798_459_200;

    fn known() -> Vec<Known> {
        let at = OffsetDateTime::from_unix_timestamp(NOW).unwrap();
        [
            (Asset::Eth, 153_806_860_995_u64),
            (Asset::Btc, 4_832_170_400_600),
            (Asset::WbtcInBtc, 100_003_557),
            (Asset::Usdc, 99_978_424),
        ]
        .map(|(asset, price)| (asset, U256::from(price), at))
        .to_vec()
    }

    #[test]
    fn everything_on_the_list_of_the_wallet_has_a_feed() {
        for network in common::networks::known()
            .iter()
            .filter(|network| !network.is_test)
        {
            let symbols = network
                .tokens
                .iter()
                .map(|token| &token.symbol)
                .chain([&network.symbol]);
            for symbol in symbols {
                let asset = asset_of(symbol);
                assert!(
                    FEEDS.iter().any(|feed| Some(feed.asset) == asset),
                    "{symbol} on {}",
                    network.name
                );
            }
        }
    }

    #[test]
    fn prices_are_exact_and_belong_to_the_right_token() {
        let networks = common::networks::known();
        let ethereum = prices_on(&networks[0], &known());
        let price = |token: Option<&str>| {
            let found = ethereum
                .iter()
                .find(|price| price.token.as_deref() == token);
            found.map(|price| price.usd.as_str())
        };

        assert_eq!(price(None), Some("1538.06860995"));
        assert_eq!(
            price(Some("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2")),
            Some("1538.06860995")
        );
        assert_eq!(
            price(Some("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48")),
            Some("0.99978424")
        );
        // 48321.704006 dollars for a bitcoin, times 1.00003557
        assert_eq!(
            price(Some("0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599")),
            Some("48323.42280901")
        );
        // No feed answered for this one, so there is no price instead of a guess.
        assert_eq!(
            price(Some("0x514910771AF9Ca656af840dff83E8264EcF986CA")),
            None
        );
    }

    #[test]
    fn test_money_has_no_price() {
        let networks = common::networks::known();
        let sepolia = networks.iter().find(|network| network.is_test).unwrap();

        assert_eq!(prices_on(sepolia, &known()), []);
    }

    #[test]
    fn old_and_impossible_prices_are_refused() {
        let feed = &FEEDS[0];
        let (price, at) = (I256::try_from(5).unwrap(), |seconds: i64| {
            U256::try_from(NOW + seconds).unwrap()
        });

        assert!(check(feed, price, at(0), NOW).is_some());
        assert!(check(feed, price, at(-HOUR - GRACE), NOW).is_some());
        assert!(
            check(feed, price, at(-HOUR - GRACE - 1), NOW).is_none(),
            "too old"
        );
        assert!(
            check(feed, price, at(DAY), NOW).is_none(),
            "from the future"
        );
        assert!(
            check(feed, price, U256::MAX, NOW).is_none(),
            "no time at all"
        );
        assert!(check(feed, I256::ZERO, at(0), NOW).is_none(), "nothing");
        assert!(
            check(feed, I256::MINUS_ONE, at(0), NOW).is_none(),
            "less than nothing"
        );
    }

    #[test]
    fn values_do_not_round_up_and_do_not_overflow() {
        let ether = U256::from(10).pow(U256::from(18));

        assert_eq!(
            write_value(value(ether * U256::from(2), 18, "1538.06860995").unwrap()),
            "3076.13"
        );
        assert_eq!(
            write_value(value(U256::from(1_999_999), 6, "0.99999").unwrap()),
            "1.99"
        );
        assert_eq!(
            write_value(value(U256::from(1), 18, "1538").unwrap()),
            "0.00"
        );
        assert_eq!(value(U256::MAX, 18, "2"), None);
        assert_eq!(value(ether, 18, "a price"), None);
        assert_eq!(
            (write(U256::from(1)), write(U256::from(100_000_000))),
            ("0.00000001".to_owned(), "1".to_owned())
        );
    }
}
