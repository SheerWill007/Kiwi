use std::{
    fmt,
    net::{IpAddr, Ipv4Addr, SocketAddr},
};

use axum::http::HeaderName;
use reqwest::Url;

/// Local only, so a fresh checkout is never reachable from the network by accident.
const DEFAULT_ADDRESS: SocketAddr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 8080);
/// The most used list of tokens. Its tokens can be found by name, and count as unverified.
const DEFAULT_LIST: &str = "https://tokens.uniswap.org/";
const DEFAULT_ALCHEMY: &str = "https://{network}.g.alchemy.com";

/// What only the API needs. `common::settings` has the rest.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    /// Where to listen.
    pub address: SocketAddr,
    /// Where users reach this API, such as `https://api.example.org`. It is part of what they sign, so a signature
    /// for one server is worthless for all others.
    pub public_url: Url,
    /// Websites that may use this API. Browser extensions always may.
    pub allowed_origins: Vec<String>,
    /// Where a proxy in front of this API writes the address of the client. Without a proxy, anybody could write
    /// anything there, so it is not used unless it is set.
    pub client_address_header: Option<HeaderName>,
    /// Whether anybody may ask the nodes through this API.
    pub forwards_questions: bool,
    pub token_lists: Vec<Url>,
    /// Who finds NFTs. Without one, people add them by hand.
    pub nft_provider: Option<NftProvider>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NftProvider {
    /// With `{network}` where the name of the network belongs.
    pub address: String,
    pub key: Secret,
}

/// Something that must not end up in a log. Whoever prints it by accident gets nothing.
#[derive(Clone, PartialEq, Eq)]
pub struct Secret(String);

impl Secret {
    #[must_use]
    pub fn reveal(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Secret")
    }
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum ConfigError {
    #[error("KIWI_API_ADDR must be an IP address and port, like 127.0.0.1:8080, not {0:?}")]
    Address(String),
    #[error(
        "KIWI_PUBLIC_URL must be an address without a path, like https://api.example.org, not {0:?}"
    )]
    PublicUrl(String),
    #[error(
        "KIWI_ALLOWED_ORIGINS must be a list of addresses without a path, like https://example.org, not {0:?}"
    )]
    Origins(String),
    #[error("KIWI_CLIENT_ADDRESS_HEADER must be the name of a header, like x-real-ip, not {0:?}")]
    Header(String),
    #[error("KIWI_RPC_PROXY must be on or off, not {0:?}")]
    Proxy(String),
    #[error("KIWI_TOKEN_LISTS must be a list of addresses that start with https://, not {0:?}")]
    Lists(String),
    /// It does not repeat the value, because most of it may be the real key.
    #[error("KIWI_ALCHEMY_KEY has only letters, digits, - and _")]
    AlchemyKey,
    #[error(
        "KIWI_ALCHEMY_URL must start with https://, or http:// on this computer, and have nothing after the server"
    )]
    AlchemyUrl,
}

impl Config {
    /// Reads the settings. `read` returns the value of a variable, which is `std::env::var` outside of tests.
    ///
    /// # Errors
    ///
    /// If a value is set but cannot be right.
    pub fn read(read: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let read = |name: &str| read(name).filter(|value| !value.trim().is_empty());
        let address = match read("KIWI_API_ADDR") {
            None => DEFAULT_ADDRESS,
            Some(text) => text.parse().map_err(|_| ConfigError::Address(text))?,
        };
        let public_url = match read("KIWI_PUBLIC_URL") {
            None => format!("http://{address}/"),
            Some(text) => text,
        };
        let public_url = origin(&public_url).ok_or(ConfigError::PublicUrl(public_url))?;
        let allowed_origins = list(read("KIWI_ALLOWED_ORIGINS"))
            .map(|text| match origin(&text) {
                Some(url) => Ok(url.origin().ascii_serialization()),
                None => Err(ConfigError::Origins(text)),
            })
            .collect::<Result<_, _>>()?;
        let client_address_header = read("KIWI_CLIENT_ADDRESS_HEADER")
            .map(|text| {
                text.to_lowercase()
                    .parse()
                    .map_err(|_| ConfigError::Header(text))
            })
            .transpose()?;
        let forwards_questions = match read("KIWI_RPC_PROXY").as_deref() {
            None | Some("off") => false,
            Some("on") => true,
            Some(other) => return Err(ConfigError::Proxy(other.to_owned())),
        };
        let lists = read("KIWI_TOKEN_LISTS").unwrap_or_else(|| DEFAULT_LIST.to_owned());
        let token_lists = list(Some(lists).filter(|text| text != "none"))
            .map(|text| match Url::parse(&text) {
                Ok(url) if url.scheme() == "https" => Ok(url),
                _ => Err(ConfigError::Lists(text)),
            })
            .collect::<Result<_, _>>()?;
        let nft_provider = read("KIWI_ALCHEMY_KEY")
            .map(|key| {
                let url = read("KIWI_ALCHEMY_URL").unwrap_or_else(|| DEFAULT_ALCHEMY.to_owned());
                nft_provider(key.trim(), url.trim())
            })
            .transpose()?;
        Ok(Self {
            address,
            public_url,
            allowed_origins,
            client_address_header,
            forwards_questions,
            token_lists,
            nft_provider,
        })
    }
}

fn nft_provider(key: &str, address: &str) -> Result<NftProvider, ConfigError> {
    let is_plain = |letter: u8| letter.is_ascii_alphanumeric() || matches!(letter, b'-' | b'_');
    if !key.bytes().all(is_plain) {
        return Err(ConfigError::AlchemyKey);
    }
    let url = origin(&address.replace("{network}", "network")).ok_or(ConfigError::AlchemyUrl)?;
    let is_here = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "https" && !is_here {
        return Err(ConfigError::AlchemyUrl);
    }
    Ok(NftProvider {
        address: address.to_owned(),
        key: Secret(key.to_owned()),
    })
}

fn list(value: Option<String>) -> impl Iterator<Item = String> {
    let text = value.unwrap_or_default();
    let items: Vec<_> = text.split(',').map(|item| item.trim().to_owned()).collect();
    items.into_iter().filter(|item| !item.is_empty())
}

/// An address of a server and nothing more.
fn origin(text: &str) -> Option<Url> {
    let url = Url::parse(text).ok()?;
    let is_plain = url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty();
    (matches!(url.scheme(), "http" | "https") && url.has_host() && is_plain).then_some(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(name: &str, value: &str) -> Result<Config, ConfigError> {
        Config::read(|asked| (asked == name).then(|| value.to_owned()))
    }

    #[test]
    fn is_careful_by_default() {
        let config = Config::read(|_| None).unwrap();

        assert!(config.address.ip().is_loopback());
        assert_eq!(config.public_url.as_str(), "http://127.0.0.1:8080/");
        assert_eq!(config.allowed_origins.len(), 0);
        assert_eq!(config.client_address_header, None);
        assert!(!config.forwards_questions);
        assert_eq!(config.nft_provider, None);
    }

    #[test]
    fn finds_nfts_only_with_a_key_and_never_prints_it() {
        let config = with("KIWI_ALCHEMY_KEY", " my-Secret_1 ").unwrap();

        let provider = config.nft_provider.clone().unwrap();
        assert_eq!(provider.key.reveal(), "my-Secret_1");
        assert_eq!(provider.address, "https://{network}.g.alchemy.com");
        assert!(!format!("{config:?}").contains("my-Secret_1"));
        // Without a key, the address alone means nothing.
        assert_eq!(
            with("KIWI_ALCHEMY_URL", "nonsense").unwrap().nft_provider,
            None
        );
    }

    #[test]
    fn sends_the_key_only_over_an_encrypted_connection() {
        let read = |url: &str| {
            Config::read(|name| match name {
                "KIWI_ALCHEMY_KEY" => Some("a-key".to_owned()),
                "KIWI_ALCHEMY_URL" => Some(url.to_owned()),
                _ => None,
            })
        };

        for right in [
            "https://{network}.example.org",
            "https://nfts.example.org/",
            "http://127.0.0.1:8545",
        ] {
            assert!(read(right).is_ok(), "{right}");
        }
        for wrong in [
            "http://nfts.example.org",
            "https://nfts.example.org/path",
            "https://nfts.example.org?key=1",
            "nfts.example.org",
        ] {
            assert_eq!(read(wrong), Err(ConfigError::AlchemyUrl), "{wrong}");
        }
        let error = with("KIWI_ALCHEMY_KEY", "half a secret").unwrap_err();
        assert!(!error.to_string().contains("half a secret"));
    }

    #[test]
    fn accepts_what_makes_sense() {
        assert_eq!(
            with("KIWI_API_ADDR", "0.0.0.0:9000")
                .unwrap()
                .address
                .to_string(),
            "0.0.0.0:9000"
        );
        let config = with("KIWI_PUBLIC_URL", "https://api.example.org").unwrap();
        assert_eq!(config.public_url.host_str(), Some("api.example.org"));
        let config = with(
            "KIWI_ALLOWED_ORIGINS",
            "https://a.example, https://b.example/,",
        )
        .unwrap();
        assert_eq!(
            config.allowed_origins,
            ["https://a.example", "https://b.example"]
        );
        assert!(with("KIWI_RPC_PROXY", "on").unwrap().forwards_questions);
        assert_eq!(
            with("KIWI_TOKEN_LISTS", "none").unwrap().token_lists.len(),
            0
        );
    }

    #[test]
    fn refuses_anything_else() {
        let mistakes = [
            ("KIWI_API_ADDR", vec!["8080", "localhost:8080", "127.0.0.1"]),
            (
                "KIWI_PUBLIC_URL",
                vec![
                    "api.example.org",
                    "https://a.example/api",
                    "ftp://a.example",
                    "https://me@a.example",
                ],
            ),
            (
                "KIWI_ALLOWED_ORIGINS",
                vec!["*", "https://a.example/path", "https://a.example,b"],
            ),
            ("KIWI_CLIENT_ADDRESS_HEADER", vec!["x real ip"]),
            ("KIWI_RPC_PROXY", vec!["yes", "true"]),
            ("KIWI_TOKEN_LISTS", vec!["http://a.example", "tokens"]),
        ];
        for (name, values) in mistakes {
            for value in values {
                assert!(with(name, value).is_err(), "{name}={value}");
            }
        }
    }
}
