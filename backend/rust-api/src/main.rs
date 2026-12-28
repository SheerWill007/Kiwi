use std::{env, error::Error, net::SocketAddr, process::ExitCode};

use common::{cache::Cache, database, settings::Settings};
use rust_api::{App, config::Config, router, start};
use tokio::{net::TcpListener, signal};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("rust-api: {error}");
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

    let read = |name: &str| env::var(name).ok();
    let (config, settings) = (Config::read(read)?, Settings::read(read)?);
    // What these libraries say can contain the address, and so the password.
    let pool = database::open(&settings.database_url, &settings.networks)
        .await
        .map_err(|_| "cannot open the database in DATABASE_URL")?;
    let cache = Cache::open(&settings.redis_url, "kiwi")
        .await
        .map_err(|_| "cannot reach Redis at REDIS_URL")?;

    let listener = TcpListener::bind(config.address).await?;
    let app = App::new(pool, cache, config, settings.networks)?;
    start(&app);
    tracing::info!(address = %listener.local_addr()?, "listening");

    axum::serve(
        listener,
        router(app).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        if let Err(error) = signal::ctrl_c().await {
            tracing::error!(%error, "cannot listen for the shutdown signal, stopping");
        }
    })
    .await?;

    Ok(())
}
