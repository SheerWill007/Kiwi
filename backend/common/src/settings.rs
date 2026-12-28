use crate::networks::{self, Network};

/// What both programs read from the environment. It holds passwords and keys, so it cannot be printed.
pub struct Settings {
    pub database_url: String,
    pub redis_url: String,
    /// The networks to serve, each with the nodes to ask.
    pub networks: Vec<Network>,
}

/// These messages name the variable and never its value, because that may be a password.
#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum SettingsError {
    #[error("{0} is missing. The example file .env.example explains it")]
    Missing(&'static str),
    #[error("KIWI_NETWORKS must be a list of chain IDs that Kiwi knows, like 1,11155111")]
    Networks,
    #[error(
        "KIWI_NODES_{0} must be a list of addresses that start with https://, or http:// on this computer"
    )]
    Nodes(i64),
}

impl Settings {
    /// Reads the settings. `read` returns the value of a variable, which is `std::env::var` outside of tests.
    ///
    /// # Errors
    ///
    /// If something is missing or cannot be right.
    pub fn read(read: impl Fn(&str) -> Option<String>) -> Result<Self, SettingsError> {
        let read = |name: &str| read(name).filter(|value| !value.trim().is_empty());
        let require = |name: &'static str| read(name).ok_or(SettingsError::Missing(name));
        Ok(Self {
            database_url: require("DATABASE_URL")?,
            redis_url: require("REDIS_URL")?,
            networks: read_networks(&read)?,
        })
    }
}

fn read_networks(read: &impl Fn(&str) -> Option<String>) -> Result<Vec<Network>, SettingsError> {
    let mut networks = networks::known();
    if let Some(wanted) = read("KIWI_NETWORKS") {
        let wanted = wanted
            .split(',')
            .map(|id| id.trim().parse::<i64>())
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| SettingsError::Networks)?;
        let is_known = |id: &i64| networks.iter().any(|network| network.chain_id == *id);
        if !wanted.iter().all(is_known) {
            return Err(SettingsError::Networks);
        }
        networks.retain(|network| wanted.contains(&network.chain_id));
    }
    for network in &mut networks {
        if let Some(nodes) = read(&format!("KIWI_NODES_{}", network.chain_id)) {
            let nodes: Vec<String> = nodes
                .split(',')
                .map(|node| node.trim().to_owned())
                .collect();
            if !nodes.iter().all(|node| is_safe(node)) {
                return Err(SettingsError::Nodes(network.chain_id));
            }
            network.servers = nodes;
        }
    }
    Ok(networks)
}

/// Encrypted on the way, or not leaving this computer at all.
fn is_safe(address: &str) -> bool {
    reqwest::Url::parse(address).is_ok_and(|url| match url.scheme() {
        "https" => true,
        "http" => matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(more: &[(&str, &str)]) -> Result<Settings, SettingsError> {
        let mut all = vec![
            ("DATABASE_URL", "postgres://a:pass@db/kiwi"),
            ("REDIS_URL", "redis://cache/"),
        ];
        all.extend(more);
        Settings::read(|name| {
            all.iter()
                .rev()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        })
    }

    #[test]
    fn uses_what_the_wallet_uses_unless_told_otherwise() {
        let settings = with(&[]).ok().unwrap();

        assert!(settings.networks == networks::known());
    }

    #[test]
    fn can_serve_fewer_networks_with_other_nodes() {
        let nodes = "https://node.example/key, http://127.0.0.1:8545";
        let settings = with(&[("KIWI_NETWORKS", "11155111, 1"), ("KIWI_NODES_1", nodes)])
            .ok()
            .unwrap();

        let ids: Vec<_> = settings
            .networks
            .iter()
            .map(|network| network.chain_id)
            .collect();
        assert_eq!(ids, [1, 11_155_111]);
        assert_eq!(
            settings.networks[0].servers,
            ["https://node.example/key", "http://127.0.0.1:8545"]
        );
    }

    #[test]
    fn says_what_is_wrong_without_repeating_it() {
        let mistakes = [
            ("DATABASE_URL", " ", SettingsError::Missing("DATABASE_URL")),
            ("REDIS_URL", "", SettingsError::Missing("REDIS_URL")),
            ("KIWI_NETWORKS", "1,secret", SettingsError::Networks),
            ("KIWI_NETWORKS", "2", SettingsError::Networks),
            (
                "KIWI_NODES_1",
                "http://secret.example",
                SettingsError::Nodes(1),
            ),
            (
                "KIWI_NODES_1",
                "https://node.example,secret",
                SettingsError::Nodes(1),
            ),
        ];
        for (name, value, expected) in mistakes {
            let error = with(&[(name, value)]).err().unwrap();

            assert_eq!(error, expected);
            assert!(!error.to_string().contains("secret"));
        }
    }
}
