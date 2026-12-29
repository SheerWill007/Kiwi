//! Who owns which NFT. A node cannot answer that, so this asks a company that has read all blocks: Alchemy.
//!
//! It learns the addresses of the accounts that are connected here, and nothing else about the people behind them.
//!
//! What it says about an NFT was written by whoever made it. So every text is cleaned here, and of all addresses for a
//! picture only the company's own copies count. One that somebody else has chosen is never opened: it would tell them
//! who looks at their NFT, or could point at something inside the network of this server.

use std::time::Duration;

use alloy_primitives::{Address, U256};
use reqwest::{Client, Url, redirect::Policy};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use utoipa::ToSchema;

use crate::{config::NftProvider, tokens::clean};

/// The wallet waits eight seconds.
const TIMEOUT: Duration = Duration::from_secs(7);
/// Some collections keep whole drawings in their metadata.
const MAX_ANSWER: usize = 20_000_000;
const MAX_COPY: usize = 10_000_000;
const MAX_ADDRESS: usize = 500;

const MAX_NAME: usize = 80;
const MAX_COLLECTION: usize = 60;
const MAX_DESCRIPTION: usize = 1000;
const MAX_TRAITS: usize = 50;
const MAX_TRAIT_NAME: usize = 40;
const MAX_TRAIT_VALUE: usize = 80;

/// What the company calls the networks.
const NETWORKS: [(i64, &str); 7] = [
    (1, "eth-mainnet"),
    (10, "opt-mainnet"),
    (56, "bnb-mainnet"),
    (137, "polygon-mainnet"),
    (8453, "base-mainnet"),
    (42161, "arb-mainnet"),
    (11_155_111, "eth-sepolia"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum Standard {
    /// Every item exists once.
    Erc721,
    /// There can be any number of the same item.
    Erc1155,
}

impl Standard {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Erc721 => "erc721",
            Self::Erc1155 => "erc1155",
        }
    }
}

/// Something that an NFT says about itself, such as "Fruit: Kiwi".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Trait {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub contract: Address,
    pub id: U256,
    pub standard: Standard,
    pub collection: String,
    pub name: String,
    pub description: String,
    pub traits: Vec<Trait>,
    pub is_known: bool,
    /// The company's copies of the picture: a small one, and one in its original size.
    pub small_copy: Option<String>,
    pub large_copy: Option<String>,
}

#[derive(Debug)]
pub struct Page {
    pub nfts: Vec<Found>,
    /// Asks for the next ones.
    pub next: Option<String>,
}

#[derive(Clone)]
pub struct Provider {
    client: Client,
    /// With `{network}` where the name of the network belongs.
    address: String,
    key: String,
}

impl Provider {
    /// # Errors
    ///
    /// If this computer cannot make encrypted connections.
    pub fn new(config: &NftProvider) -> Result<Self, reqwest::Error> {
        Ok(Self {
            client: Client::builder()
                .timeout(TIMEOUT)
                // Whoever answers there cannot send this server somewhere else.
                .redirect(Policy::none())
                .build()?,
            address: config.address.clone(),
            key: config.key.reveal().to_owned(),
        })
    }

    pub fn knows(chain_id: i64) -> bool {
        NETWORKS.iter().any(|(known, _)| *known == chain_id)
    }

    fn address_for(&self, chain_id: i64) -> Option<Url> {
        let (_, network) = NETWORKS.iter().find(|(known, _)| *known == chain_id)?;
        Url::parse(&self.address.replace("{network}", network)).ok()
    }

    /// The NFTs of an account, up to 100 at once. `None` if there is no useful answer.
    pub async fn owned_by(
        &self,
        chain_id: i64,
        account: Address,
        page: Option<&str>,
    ) -> Option<Page> {
        let mut address = self
            .address_for(chain_id)?
            .join("nft/v3/getNFTsForOwner")
            .ok()?;
        address
            .query_pairs_mut()
            .append_pair("owner", &account.to_checksum(None))
            .append_pair("withMetadata", "true")
            .append_pair("pageSize", "100")
            .extend_pairs(page.map(|page| ("pageKey", page)));
        let body = self.load(address, true, MAX_ANSWER).await?;
        let raw: RawPage = serde_json::from_slice(&body).ok()?;
        Some(Page {
            // One by one, so that a strange one does not cost the others.
            nfts: raw
                .owned_nfts
                .into_iter()
                .filter_map(|nft| self.read(nft))
                .collect(),
            next: raw.page_key.filter(|page| is_page(page)),
        })
    }

    /// One of the company's copies of a picture, as it is.
    pub async fn copy(&self, address: &str) -> Option<Vec<u8>> {
        let address = Url::parse(address).ok().filter(|url| self.is_copy(url))?;
        self.load(address, false, MAX_COPY).await
    }

    async fn load(&self, address: Url, needs_key: bool, most: usize) -> Option<Vec<u8>> {
        let host = address.host_str().unwrap_or_default().to_owned();
        let mut request = self.client.get(address);
        if needs_key {
            // In a header, because addresses end up in logs.
            request = request.bearer_auth(&self.key);
        }
        let mut response = match request.send().await {
            Ok(response) if response.status().is_success() => response,
            Ok(response) => {
                let status = response.status().as_u16();
                tracing::warn!(host, status, "the NFT provider said no");
                return None;
            }
            // What the library says about a problem contains the address, and that contains the account.
            Err(_) => {
                tracing::warn!(host, "the NFT provider does not answer");
                return None;
            }
        };
        let mut body = Vec::new();
        while let Some(part) = response.chunk().await.ok()? {
            if body.len() + part.len() > most {
                return None;
            }
            body.extend_from_slice(&part);
        }
        Some(body)
    }

    /// Whether the company itself keeps this file. Everything else is an address that somebody else has chosen.
    fn is_copy(&self, url: &Url) -> bool {
        let host = url.host_str().unwrap_or_default();
        let is_theirs = host.ends_with(".alchemy.com")
            || (host == "res.cloudinary.com" && url.path().starts_with("/alchemyapi/"));
        (url.scheme() == "https" && is_theirs)
            // Only for another address in the settings, such as a server for tests.
            || self
                .address_for(1)
                .is_some_and(|own| own.origin() == url.origin())
    }

    /// Understands one NFT, and leaves out what cannot be right.
    fn read(&self, value: Value) -> Option<Found> {
        let raw: RawNft = serde_json::from_value(value).ok()?;
        let standard = match raw.token_type.as_str() {
            "ERC721" => Standard::Erc721,
            "ERC1155" => Standard::Erc1155,
            _ => return None,
        };
        let is_number =
            !raw.token_id.is_empty() && raw.token_id.bytes().all(|digit| digit.is_ascii_digit());
        let id = is_number.then(|| raw.token_id.parse().ok()).flatten()?;
        let reviewed = raw.contract.open_sea_metadata.unwrap_or_default();
        let is_spam = raw.contract.is_spam.unwrap_or(false);
        let collection = [raw.contract.name, reviewed.collection_name]
            .iter()
            .map(|name| words(name, MAX_COLLECTION))
            .find(|name| !name.is_empty())
            .unwrap_or_default();
        let image = raw.image.unwrap_or_default();
        let copy = |address: Option<String>| {
            address
                .filter(|text| text.len() <= MAX_ADDRESS)
                .and_then(|text| Url::parse(&text).ok())
                .filter(|url| self.is_copy(url))
                .map(String::from)
        };
        Some(Found {
            contract: raw.contract.address,
            id,
            standard,
            collection,
            name: words(&raw.name, MAX_NAME),
            description: words(&raw.description, MAX_DESCRIPTION),
            traits: raw
                .raw
                .and_then(|raw| lenient::<RawMetadata>(raw.metadata))
                .map_or_default(|metadata| read_traits(&metadata.attributes)),
            is_known: !is_spam
                && matches!(
                    reviewed.safelist_request_status.as_deref(),
                    Some("verified" | "approved")
                ),
            small_copy: copy(image.thumbnail_url),
            large_copy: copy(image.png_url),
        })
    }
}

/// A place in the list, in the company's own words. The wallet sends it back, so it can be anything by then.
pub fn is_page(text: &str) -> bool {
    let is_plain = |letter: u8| {
        letter.is_ascii_alphanumeric() || matches!(letter, b'+' | b'/' | b'=' | b'-' | b'_')
    };
    (1..=MAX_ADDRESS).contains(&text.len()) && text.bytes().all(is_plain)
}

/// Numbers and yes or no are words as well. Everything else is none.
fn words(value: &Value, most: usize) -> String {
    match value {
        // Cut before cleaning, because somebody could hide a million invisible characters in there.
        Value::String(text) => clean(&text.chars().take(most * 4).collect::<String>(), most),
        Value::Number(number) => clean(&number.to_string(), most),
        Value::Bool(answer) => answer.to_string(),
        _ => String::new(),
    }
}

fn read_traits(value: &Value) -> Vec<Trait> {
    let list = value.as_array().map_or_default(Vec::as_slice);
    list.iter()
        .take(MAX_TRAITS)
        .map(|item| Trait {
            name: words(&item["trait_type"], MAX_TRAIT_NAME),
            value: words(&item["value"], MAX_TRAIT_VALUE),
        })
        .filter(|item| !item.value.is_empty())
        .collect()
}

fn lenient<T: DeserializeOwned>(value: Value) -> Option<T> {
    serde_json::from_value(value).ok()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPage {
    owned_nfts: Vec<Value>,
    page_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawNft {
    contract: RawContract,
    token_id: String,
    token_type: String,
    #[serde(default)]
    name: Value,
    #[serde(default)]
    description: Value,
    image: Option<RawImage>,
    raw: Option<RawStory>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawContract {
    address: Address,
    #[serde(default)]
    name: Value,
    /// Only for customers who pay.
    is_spam: Option<bool>,
    open_sea_metadata: Option<RawReview>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawReview {
    #[serde(default)]
    collection_name: Value,
    /// What the marketplace `OpenSea` thinks of the collection.
    safelist_request_status: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawImage {
    thumbnail_url: Option<String>,
    png_url: Option<String>,
}

#[derive(Deserialize)]
struct RawStory {
    #[serde(default)]
    metadata: Value,
}

#[derive(Deserialize)]
struct RawMetadata {
    #[serde(default)]
    attributes: Value,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::config::Config;

    const CONTRACT: &str = "0x1111111111111111111111111111111111111111";
    const COPY: &str = "https://res.cloudinary.com/alchemyapi/image/upload/thumbnailv2/a/1";

    fn provider() -> Provider {
        let config =
            Config::read(|name| (name == "KIWI_ALCHEMY_KEY").then(|| "a-key-for-tests".to_owned()))
                .unwrap();
        Provider::new(&config.nft_provider.unwrap()).unwrap()
    }

    /// As in a real answer, but short.
    fn nft() -> Value {
        json!({
            "contract": {
                "address": CONTRACT, "name": "Kiwi Cards", "symbol": "CARD", "tokenType": "ERC721", "isSpam": false,
                "openSeaMetadata": { "collectionName": "Cards", "safelistRequestStatus": "verified" }
            },
            "tokenId": "42", "tokenType": "ERC721", "name": "Card 42", "description": "A card.", "balance": "1",
            "image": {
                "cachedUrl": "https://nft2-cdn.alchemy.com/a/1", "thumbnailUrl": COPY,
                "pngUrl": "https://nft2-cdn.alchemy.com/a/1", "contentType": "image/svg+xml",
                "originalUrl": "https://evil.example/1.svg"
            },
            "raw": { "metadata": { "attributes": [{ "trait_type": "Seeds", "value": 12 }] }, "error": null }
        })
    }

    fn with(path: &str, value: Value) -> Value {
        let mut nft = nft();
        *nft.pointer_mut(path).unwrap() = value;
        nft
    }

    #[test]
    fn reads_what_it_needs() {
        let found = provider().read(nft()).unwrap();

        assert_eq!(found.contract, CONTRACT.parse::<Address>().unwrap());
        assert_eq!(found.id, U256::from(42));
        assert_eq!((found.standard, found.is_known), (Standard::Erc721, true));
        assert_eq!(
            [&found.collection, &found.name, &found.description],
            ["Kiwi Cards", "Card 42", "A card."]
        );
        assert_eq!(
            found.traits,
            [Trait {
                name: "Seeds".to_owned(),
                value: "12".to_owned()
            }]
        );
        assert_eq!(found.small_copy.as_deref(), Some(COPY));
        assert_eq!(
            found.large_copy.as_deref(),
            Some("https://nft2-cdn.alchemy.com/a/1")
        );
    }

    #[test]
    fn cleans_every_text() {
        let provider = provider();
        let long = "x".repeat(100_000);

        let found = provider
            .read(with(
                "/name",
                json!(format!("Kiwi\u{202e}\n<b>card</b>\u{200b}{long}")),
            ))
            .unwrap();
        assert!(
            found.name.starts_with("Kiwi <b>card</b>xxx"),
            "{}",
            found.name
        );
        assert_eq!(found.name.chars().count(), MAX_NAME);
        let found = provider
            .read(with("/description", json!(["not", "a", "text"])))
            .unwrap();
        assert_eq!(found.description, "");
        for odd in [
            json!(null),
            json!("x"),
            json!({ "a": 1 }),
            json!([1, null, { "value": {} }]),
        ] {
            let found = provider
                .read(with("/raw/metadata/attributes", odd))
                .unwrap();
            assert_eq!(found.traits, []);
        }
        let many = json!(vec![json!({ "trait_type": "n", "value": 1 }); 1000]);
        let found = provider
            .read(with("/raw/metadata/attributes", many))
            .unwrap();
        assert_eq!(found.traits.len(), MAX_TRAITS);
        assert!(
            provider
                .read(with("/raw/metadata", json!("not json")))
                .is_some()
        );
        assert!(provider.read(with("/raw", json!(null))).is_some());
        assert!(provider.read(with("/image", json!(null))).is_some());
    }

    #[test]
    fn takes_only_pictures_that_the_company_keeps_itself() {
        let provider = provider();
        for address in [
            "https://evil.example/1.png",
            "http://nft2-cdn.alchemy.com/a/1",
            "https://alchemy.com.evil.example/1.png",
            "https://evilalchemy.com/1.png",
            "https://res.cloudinary.com/somebody-else/1.png",
            "https://res.cloudinary.com/alchemyapi/../somebody-else/1.png",
            "https://nft2-cdn.alchemy.com@evil.example/1.png",
            "https://127.0.0.1/admin",
            "http://169.254.169.254/latest/meta-data",
            "file:///etc/passwd",
            "data:image/svg+xml,<svg onload=alert(1)>",
            "ipfs://bafy",
            "",
        ] {
            let found = provider
                .read(with("/image/thumbnailUrl", json!(address)))
                .unwrap();
            assert_eq!(found.small_copy, None, "{address}");
        }
        let long = format!("https://nft2-cdn.alchemy.com/{}", "a".repeat(MAX_ADDRESS));
        let found = provider.read(with("/image/pngUrl", json!(long))).unwrap();
        assert_eq!(found.large_copy, None);
    }

    #[test]
    fn knows_only_collections_that_somebody_vouches_for() {
        let provider = provider();
        let is_known = |nft: Value| provider.read(nft).unwrap().is_known;
        let status = "/contract/openSeaMetadata/safelistRequestStatus";

        assert!(is_known(with(status, json!("approved"))));
        for other in [
            json!("requested"),
            json!("not_requested"),
            json!(null),
            json!("Verified"),
        ] {
            assert!(!is_known(with(status, other.clone())), "{other}");
        }
        // Somebody can buy a verified collection and fill it with traps.
        assert!(!is_known(with("/contract/isSpam", json!(true))));
        // Only paying customers hear about that.
        assert!(is_known(with("/contract/isSpam", json!(null))));
        assert!(!is_known(with("/contract/openSeaMetadata", json!(null))));
    }

    #[test]
    fn leaves_out_what_is_no_nft() {
        let provider = provider();
        for (path, value) in [
            ("/tokenType", json!("NOT_A_CONTRACT")),
            ("/tokenId", json!("")),
            ("/tokenId", json!("0x2a")),
            ("/tokenId", json!("-1")),
            ("/tokenId", json!("9".repeat(79))),
            ("/tokenId", json!(42)),
            ("/contract/address", json!("0x11")),
        ] {
            assert!(
                provider.read(with(path, value.clone())).is_none(),
                "{path} {value}"
            );
        }
        assert!(provider.read(json!("nonsense")).is_none());
    }

    #[test]
    fn believes_nobody_about_a_place_in_the_list() {
        assert!(is_page("MHg1N2YxODg3YThiZjE5YjE0ZmMwZGY2Zg=="));
        for wrong in ["", "a b", "a&owner=0x", "a#b", "ä", &"a".repeat(501)] {
            assert!(!is_page(wrong), "{wrong}");
        }
    }
}
