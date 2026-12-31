//! What has to happen now and then, without anybody asking.

use std::time::Duration;

use sqlx::PgPool;
use tokio::time::{interval, sleep};

use crate::{app::App, error::ErrorCode, live, tokens};

const HOUR: Duration = Duration::from_hours(1);
const DAY: Duration = Duration::from_hours(24);
/// A list that could not be read is tried again after this time.
const SOON: Duration = Duration::from_mins(5);
/// How many pictures of NFTs stay in the database. That is usually less than half a gigabyte.
const MOST_PICTURES: i64 = 20_000;

/// Starts everything that runs beside the requests.
pub fn start(app: &App) {
    tokio::spawn(live::relay(app.clone()));
    let (pool, lists) = (app.pool.clone(), app.config.token_lists.clone());
    tokio::spawn(async move {
        loop {
            let is_complete = tokens::refresh(&pool, &lists).await;
            sleep(if is_complete { DAY } else { SOON }).await;
        }
    });
    let pool = app.pool.clone();
    tokio::spawn(async move {
        let mut hours = interval(HOUR);
        loop {
            hours.tick().await;
            if let Err(error) = forget(&pool).await {
                let _ = ErrorCode::from(error);
            }
        }
    });
}

/// Deletes what is no longer needed. Whoever has not come back for 90 days is forgotten completely.
///
/// # Errors
///
/// If the database does not answer.
pub async fn forget(pool: &PgPool) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM user_sessions WHERE expires_at < now()")
        .execute(pool)
        .await?;
    sqlx::query!("DELETE FROM users WHERE last_seen_on < current_date - 90")
        .execute(pool)
        .await?;
    // A device that is gone. One that is still in use writes its list again now and then.
    sqlx::query!("DELETE FROM connected_dapps WHERE updated_at < now() - interval '90 days'")
        .execute(pool)
        .await?;
    sqlx::query!("DELETE FROM audit_events WHERE happened_at < now() - interval '180 days'")
        .execute(pool)
        .await?;
    // The wallet has its own list of what it sent. This one is only there to tell it about the result.
    sqlx::query!("DELETE FROM transactions WHERE created_at < now() - interval '30 days'")
        .execute(pool)
        .await?;
    // Usually sold or given away. The provider would still name it otherwise.
    sqlx::query!("DELETE FROM nft_metadata WHERE seen_at < now() - interval '30 days'")
        .execute(pool)
        .await?;
    make_room(pool, MOST_PICTURES).await
}

/// Lets go of the oldest pictures. Whoever wants to see one of them gets it drawn again.
///
/// # Errors
///
/// If the database does not answer.
pub async fn make_room(pool: &PgPool, most: i64) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE nft_metadata SET picture = NULL WHERE picture IS NOT NULL AND seen_at <= (
             SELECT seen_at FROM nft_metadata WHERE picture IS NOT NULL ORDER BY seen_at DESC OFFSET $1 LIMIT 1
         )",
        most
    )
    .execute(pool)
    .await?;
    Ok(())
}
