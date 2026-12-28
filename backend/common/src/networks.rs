use alloy_primitives::Address;
use serde::Deserialize;

/// The wallet's own lists, copied by `pnpm generate:lists`. A test over there notices an old copy.
const LISTS: &str = include_str!("../lists.json");

/// A network that the wallet knows.
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Network {
    pub chain_id: i64,
    pub name: String,
    pub symbol: String,
    /// Asked in this order. An address can contain a personal key, so it must never be printed.
    pub servers: Vec<String>,
    /// Money on a test network is worth nothing.
    pub is_test: bool,
    /// The tokens that count as verified.
    pub tokens: Vec<Token>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Token {
    pub address: Address,
    pub symbol: String,
    pub name: String,
    pub decimals: u8,
}

/// Every network that the wallet knows, in the order of the wallet.
///
/// # Panics
///
/// If the copied list is broken. A test reads it, so this cannot happen in a program that passed its tests.
#[must_use]
#[allow(
    clippy::expect_used,
    reason = "the list is part of the program, and a test reads it"
)]
pub fn known() -> Vec<Network> {
    serde_json::from_str(LISTS).expect("lists.json is valid")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_copied_list_can_be_read() {
        let networks = known();

        assert_eq!(networks.len(), 7);
        for network in networks {
            assert!(!network.servers.is_empty() && !network.tokens.is_empty());
            assert!(
                network
                    .servers
                    .iter()
                    .all(|server| server.starts_with("https://"))
            );
        }
    }
}
