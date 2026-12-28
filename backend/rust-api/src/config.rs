use std::net::{Ipv4Addr, SocketAddr};

/// Local only, so a fresh checkout is never reachable from the network by accident.
const DEFAULT_ADDRESS: SocketAddr =
    SocketAddr::new(std::net::IpAddr::V4(Ipv4Addr::LOCALHOST), 8080);

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum ConfigError {
    #[error("KIWI_API_ADDR must be an IP address and port, like 127.0.0.1:8080, not {0:?}")]
    InvalidAddress(String),
}

/// Reads the value of `KIWI_API_ADDR`.
///
/// # Errors
///
/// Returns [`ConfigError::InvalidAddress`] if the value is set but is not an IP address and port.
pub fn bind_address(value: Option<&str>) -> Result<SocketAddr, ConfigError> {
    match value {
        None => Ok(DEFAULT_ADDRESS),
        Some(text) => text
            .parse()
            .map_err(|_| ConfigError::InvalidAddress(text.to_owned())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_to_localhost() {
        let address = bind_address(None).unwrap();

        assert!(address.ip().is_loopback());
    }

    #[test]
    fn accepts_an_address_and_port() {
        assert_eq!(
            bind_address(Some("0.0.0.0:9000")).unwrap().to_string(),
            "0.0.0.0:9000"
        );
    }

    #[test]
    fn rejects_anything_else() {
        for value in ["", "8080", "localhost:8080", "127.0.0.1"] {
            assert_eq!(
                bind_address(Some(value)),
                Err(ConfigError::InvalidAddress(value.to_owned()))
            );
        }
    }
}
