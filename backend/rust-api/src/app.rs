use std::sync::Arc;

use alloy_primitives::Address;
use common::{
    cache::{Cache, News},
    networks::Network,
    node::Node,
};
use sqlx::PgPool;
use tokio::sync::{Mutex, broadcast};

use crate::{config::Config, error::ErrorCode, nft_provider::Provider, nfts::Workshop};

/// More news than this can wait for a slow listener. After that it misses the oldest.
const WAITING_NEWS: usize = 256;

/// Everything that a request can use.
#[derive(Clone)]
pub struct App {
    pub pool: PgPool,
    pub cache: Cache,
    pub config: Arc<Config>,
    pub places: Arc<Vec<Place>>,
    /// News about all accounts. Each listener picks its own.
    pub news: broadcast::Sender<(Address, News)>,
    /// Held while the prices are read, so that many requests at once lead to one question.
    pub price_reader: Arc<Mutex<()>>,
    /// Who finds NFTs, if this server has somebody for that.
    pub nft_provider: Option<Provider>,
    pub workshop: Arc<Workshop>,
}

/// A network, and the nodes to ask about it.
pub struct Place {
    pub network: Network,
    pub node: Node,
}

impl App {
    /// # Errors
    ///
    /// If this computer cannot make encrypted connections.
    pub fn new(
        pool: PgPool,
        cache: Cache,
        config: Config,
        networks: Vec<Network>,
    ) -> Result<Self, reqwest::Error> {
        let places = networks
            .into_iter()
            .map(|network| {
                Ok(Place {
                    node: Node::new(&network)?,
                    network,
                })
            })
            .collect::<Result<_, reqwest::Error>>()?;
        let nft_provider = config
            .nft_provider
            .as_ref()
            .map(Provider::new)
            .transpose()?;
        Ok(Self {
            pool,
            cache,
            config: Arc::new(config),
            places: Arc::new(places),
            news: broadcast::Sender::new(WAITING_NEWS),
            price_reader: Arc::default(),
            nft_provider,
            workshop: Arc::default(),
        })
    }

    /// The network with this chain ID.
    ///
    /// # Errors
    ///
    /// If this server does not know it.
    pub fn place(&self, chain_id: i64) -> Result<&Place, ErrorCode> {
        self.places
            .iter()
            .find(|place| place.network.chain_id == chain_id)
            .ok_or(ErrorCode::NotFound)
    }
}
