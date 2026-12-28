use std::time::Duration;

use alloy_primitives::{Address, B256};
use redis::{Client, RedisResult, aio::ConnectionManager, cmd, pipe};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

/// Short-lived things in Redis: single-use codes, counters, answers of others, and news between the programs. If all
/// of it gets lost, nothing is broken for longer than a few minutes.
#[derive(Clone)]
pub struct Cache {
    client: Client,
    connection: ConnectionManager,
    /// Every name starts with this, so that others can use the same Redis.
    prefix: String,
}

/// Something new about an account. It says what to look at and not what it is, so there is nothing to protect here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum News {
    Transfers { chain_id: i64 },
    Approvals { chain_id: i64 },
    Transaction { chain_id: i64, hash: B256 },
}

impl Cache {
    /// # Errors
    ///
    /// If the address is none, or nobody answers there.
    pub async fn open(url: &str, prefix: &str) -> RedisResult<Self> {
        let client = Client::open(url)?;
        let connection = client.get_connection_manager().await?;
        Ok(Self {
            client,
            connection,
            prefix: prefix.to_owned(),
        })
    }

    fn name(&self, key: &str) -> String {
        format!("{}:{key}", self.prefix)
    }

    /// # Errors
    ///
    /// If Redis does not answer.
    pub async fn store<T: Serialize + Sync>(
        &self,
        key: &str,
        value: &T,
        time: Duration,
    ) -> RedisResult<()> {
        let text = serde_json::to_string(value).unwrap_or_default();
        let mut connection = self.connection.clone();
        cmd("SET")
            .arg(self.name(key))
            .arg(text)
            .arg("PX")
            .arg(millis(time))
            .query_async(&mut connection)
            .await
    }

    /// What was stored under this name. Something unreadable counts as nothing.
    ///
    /// # Errors
    ///
    /// If Redis does not answer.
    pub async fn load<T: DeserializeOwned>(&self, key: &str) -> RedisResult<Option<T>> {
        let mut connection = self.connection.clone();
        let text: Option<String> = cmd("GET")
            .arg(self.name(key))
            .query_async(&mut connection)
            .await?;
        Ok(text.and_then(|text| serde_json::from_str(&text).ok()))
    }

    /// Like `load`, but only the first one who asks gets it.
    ///
    /// # Errors
    ///
    /// If Redis does not answer.
    pub async fn take<T: DeserializeOwned>(&self, key: &str) -> RedisResult<Option<T>> {
        let mut connection = self.connection.clone();
        let text: Option<String> = cmd("GETDEL")
            .arg(self.name(key))
            .query_async(&mut connection)
            .await?;
        Ok(text.and_then(|text| serde_json::from_str(&text).ok()))
    }

    /// Counts how often this happens, starting again after the given time.
    ///
    /// # Errors
    ///
    /// If Redis does not answer.
    pub async fn count(&self, key: &str, time: Duration) -> RedisResult<u64> {
        let (name, mut connection) = (self.name(key), self.connection.clone());
        let (count, _): (u64, i64) = pipe()
            .atomic()
            .cmd("INCR")
            .arg(&name)
            .cmd("PEXPIRE")
            .arg(&name)
            .arg(millis(time))
            .arg("NX")
            .query_async(&mut connection)
            .await?;
        Ok(count)
    }

    /// Transactions that are not in a block yet.
    ///
    /// # Errors
    ///
    /// If Redis does not answer.
    pub async fn wait_for(&self, chain_id: i64, transaction: B256) -> RedisResult<()> {
        let mut connection = self.connection.clone();
        let name = self.name(&format!("pending:{chain_id}"));
        cmd("SADD")
            .arg(name)
            .arg(transaction.to_string())
            .query_async(&mut connection)
            .await
    }

    /// # Errors
    ///
    /// If Redis does not answer.
    pub async fn waiting(&self, chain_id: i64) -> RedisResult<Vec<B256>> {
        let mut connection = self.connection.clone();
        let name = self.name(&format!("pending:{chain_id}"));
        let found: Vec<String> = cmd("SMEMBERS")
            .arg(name)
            .query_async(&mut connection)
            .await?;
        Ok(found.iter().filter_map(|text| text.parse().ok()).collect())
    }

    /// # Errors
    ///
    /// If Redis does not answer.
    pub async fn stop_waiting(&self, chain_id: i64, transaction: B256) -> RedisResult<()> {
        let mut connection = self.connection.clone();
        let name = self.name(&format!("pending:{chain_id}"));
        cmd("SREM")
            .arg(name)
            .arg(transaction.to_string())
            .query_async(&mut connection)
            .await
    }

    /// Tells every API that is running about something new.
    ///
    /// # Errors
    ///
    /// If Redis does not answer.
    pub async fn announce(&self, account: Address, news: News) -> RedisResult<()> {
        let text = serde_json::to_string(&(account, news)).unwrap_or_default();
        let mut connection = self.connection.clone();
        cmd("PUBLISH")
            .arg(self.name("news"))
            .arg(text)
            .query_async(&mut connection)
            .await
    }

    /// Everything that is announced from now on.
    ///
    /// # Errors
    ///
    /// If Redis does not answer.
    pub async fn listen(
        &self,
    ) -> RedisResult<impl futures_util::Stream<Item = (Address, News)> + use<>> {
        use futures_util::StreamExt;

        let mut channel = self.client.get_async_pubsub().await?;
        channel.subscribe(self.name("news")).await?;
        Ok(channel.into_on_message().filter_map(|message| {
            let text = message.get_payload::<String>().unwrap_or_default();
            std::future::ready(serde_json::from_str(&text).ok())
        }))
    }
}

fn millis(time: Duration) -> u64 {
    u64::try_from(time.as_millis()).unwrap_or(u64::MAX)
}

#[cfg(test)]
#[allow(clippy::expect_used, reason = "says what is missing")]
mod tests {
    use std::env;

    use futures_util::StreamExt;
    use uuid::Uuid;

    use super::*;

    const LONG: Duration = Duration::from_mins(1);

    /// Every test has names of its own.
    async fn cache() -> Cache {
        let url = env::var("REDIS_URL").expect("REDIS_URL is not set. Use scripts/services.ts");
        Cache::open(&url, &Uuid::now_v7().to_string())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_code_can_be_taken_only_once_even_by_many_at_the_same_time() {
        let cache = cache().await;
        cache.store("code", &"value", LONG).await.unwrap();

        let attempts = (0..20).map(|_| async { cache.take::<String>("code").await.unwrap() });
        let winners = futures_util::future::join_all(attempts)
            .await
            .into_iter()
            .flatten()
            .count();

        assert_eq!(winners, 1);
    }

    #[tokio::test]
    async fn things_disappear_when_their_time_is_up() {
        let cache = cache().await;
        cache
            .store("short", &1, Duration::from_millis(50))
            .await
            .unwrap();
        assert_eq!(cache.load("short").await.unwrap(), Some(1));

        tokio::time::sleep(Duration::from_millis(80)).await;

        assert_eq!(cache.load::<i32>("short").await.unwrap(), None);
    }

    #[tokio::test]
    async fn counting_starts_again_after_the_time_and_not_after_the_last_one() {
        let cache = cache().await;
        let time = Duration::from_millis(300);
        for expected in 1..=3 {
            assert_eq!(cache.count("tries", time).await.unwrap(), expected);
            tokio::time::sleep(Duration::from_millis(60)).await;
        }

        tokio::time::sleep(Duration::from_millis(200)).await;

        assert_eq!(cache.count("tries", time).await.unwrap(), 1);
    }

    #[tokio::test]
    async fn news_reach_everybody_who_listens_and_nobody_with_another_name() {
        let (cache, other) = (cache().await, cache().await);
        let account = Address::repeat_byte(7);
        let mut listeners = [
            cache.listen().await.unwrap().boxed(),
            cache.listen().await.unwrap().boxed(),
        ];

        other
            .announce(account, News::Transfers { chain_id: 5 })
            .await
            .unwrap();
        cache
            .announce(account, News::Transfers { chain_id: 1 })
            .await
            .unwrap();

        for listener in &mut listeners {
            let news = tokio::time::timeout(Duration::from_secs(5), listener.next())
                .await
                .unwrap();
            assert_eq!(news, Some((account, News::Transfers { chain_id: 1 })));
        }
    }

    #[tokio::test]
    async fn remembers_which_transactions_wait() {
        let cache = cache().await;
        let (one, two) = (B256::repeat_byte(1), B256::repeat_byte(2));
        for transaction in [one, two, two] {
            cache.wait_for(1, transaction).await.unwrap();
        }
        cache.stop_waiting(1, one).await.unwrap();

        assert_eq!(cache.waiting(1).await.unwrap(), [two]);
        assert_eq!(cache.waiting(2).await.unwrap(), Vec::<B256>::new());
    }
}
