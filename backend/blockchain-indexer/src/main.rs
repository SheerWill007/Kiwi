use std::{env, error::Error, process::ExitCode, time::Duration};

use blockchain_indexer::Follower;
use common::{cache::Cache, database, settings::Settings};
use tokio::{signal, time::MissedTickBehavior};
use tracing_subscriber::EnvFilter;

/// How often each network is looked at.
const PAUSE: Duration = Duration::from_secs(12);

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("blockchain-indexer: {error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), Box<dyn Error>> {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(filter)
        .init();

    let settings = Settings::read(|name| env::var(name).ok())?;
    // What these libraries say can contain the address, and so the password.
    let pool = database::open(&settings.database_url, &settings.networks)
        .await
        .map_err(|_| "cannot open the database in DATABASE_URL")?;
    let cache = Cache::open(&settings.redis_url, "kiwi")
        .await
        .map_err(|_| "cannot reach Redis at REDIS_URL")?;

    for network in settings.networks {
        let (chain_id, follower) = (
            network.chain_id,
            Follower::new(pool.clone(), cache.clone(), network)?,
        );
        tokio::spawn(async move {
            let mut rounds = tokio::time::interval(PAUSE);
            rounds.set_missed_tick_behavior(MissedTickBehavior::Delay);
            loop {
                rounds.tick().await;
                match follower.round().await {
                    Ok(()) => tracing::debug!(chain_id, "looked at the network"),
                    Err(error) => tracing::warn!(chain_id, %error, "will try again"),
                }
            }
        });
    }
    tracing::info!("following");
    signal::ctrl_c().await?;
    Ok(())
}
