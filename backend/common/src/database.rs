use std::time::Duration;

use alloy_primitives::{Address, U256};
use sqlx::{PgPool, migrate::Migrator, postgres::PgPoolOptions, types::BigDecimal};

use crate::networks::Network;

/// Every change of the tables, in order.
pub static MIGRATIONS: Migrator = sqlx::migrate!("../../database/migrations");

/// Connects, brings the tables up to date, and fills in what the wallet knows.
///
/// # Errors
///
/// If the database cannot be reached or does not accept a change.
pub async fn open(url: &str, networks: &[Network]) -> Result<PgPool, sqlx::Error> {
    let pool = PgPoolOptions::new()
        .max_connections(20)
        .acquire_timeout(Duration::from_secs(5))
        .connect(url)
        .await?;
    MIGRATIONS.run(&pool).await?;
    fill_in(&pool, networks).await?;
    Ok(pool)
}

/// Writes the networks and verified tokens of the wallet into the tables.
///
/// # Errors
///
/// If the database does not accept them.
pub async fn fill_in(pool: &PgPool, networks: &[Network]) -> Result<(), sqlx::Error> {
    let mut change = pool.begin().await?;
    for network in networks {
        sqlx::query!(
            "INSERT INTO networks (chain_id, name, symbol, is_test) VALUES ($1, $2, $3, $4)
             ON CONFLICT (chain_id) DO UPDATE
             SET name = excluded.name, symbol = excluded.symbol, is_test = excluded.is_test",
            network.chain_id,
            network.name,
            network.symbol,
            network.is_test
        )
        .execute(&mut *change)
        .await?;
        // One that is no longer on the list is no longer verified.
        sqlx::query!(
            "DELETE FROM tokens WHERE chain_id = $1 AND is_verified",
            network.chain_id
        )
        .execute(&mut *change)
        .await?;
        for token in &network.tokens {
            sqlx::query!(
                "INSERT INTO tokens (chain_id, address, symbol, name, decimals, is_verified)
                 VALUES ($1, $2, $3, $4, $5, true)
                 ON CONFLICT (chain_id, address) DO UPDATE
                 SET symbol = excluded.symbol, name = excluded.name, decimals = excluded.decimals,
                     is_verified = true, list = NULL",
                network.chain_id,
                token.address.as_slice(),
                token.symbol,
                token.name,
                i16::from(token.decimals)
            )
            .execute(&mut *change)
            .await?;
        }
    }
    change.commit().await
}

/// Amounts on a blockchain are whole numbers with up to 78 digits.
#[must_use]
pub fn to_decimal(amount: U256) -> BigDecimal {
    let size = BigDecimal::from(1_u128 << 64);
    amount
        .into_limbs()
        .iter()
        .rev()
        .fold(BigDecimal::from(0), |sum, part| {
            sum * &size + BigDecimal::from(*part)
        })
}

/// The other way round. Anything that is no whole number of that size is `None`.
#[must_use]
pub fn to_amount(decimal: &BigDecimal) -> Option<U256> {
    decimal
        .is_integer()
        .then(|| decimal.with_scale(0).to_plain_string().parse().ok())
        .flatten()
}

/// Reads an address. The tables only accept the right length, so this always works for what comes from there.
#[must_use]
pub fn to_address(bytes: &[u8]) -> Option<Address> {
    Address::try_from(bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amounts_survive_the_database_exactly() {
        for amount in [
            U256::ZERO,
            U256::from(1),
            U256::from(10).pow(U256::from(18)),
            U256::MAX,
        ] {
            assert_eq!(to_amount(&to_decimal(amount)), Some(amount));
        }
        for wrong in ["0.5", "-1"] {
            assert_eq!(to_amount(&wrong.parse().unwrap()), None);
        }
    }

    #[sqlx::test(migrator = "MIGRATIONS")]
    async fn knows_what_the_wallet_knows_even_after_an_update(pool: PgPool) {
        let mut networks = crate::networks::known();
        fill_in(&pool, &networks).await.unwrap();
        // An update takes a token off the list and renames another one.
        let removed = networks[0].tokens.remove(0);
        networks[0].tokens[0].name = "Renamed".to_owned();
        fill_in(&pool, &networks).await.unwrap();

        let found =
            sqlx::query!("SELECT address, name FROM tokens WHERE chain_id = 1 AND is_verified")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(found.len(), networks[0].tokens.len());
        assert!(
            found
                .iter()
                .all(|token| token.address != removed.address.as_slice())
        );
        assert!(found.iter().any(|token| token.name == "Renamed"));
    }

    /// The names of all columns, as `table.column`.
    async fn columns(pool: &PgPool) -> Vec<String> {
        sqlx::query_scalar!(
            r#"SELECT table_name || '.' || column_name AS "name!" FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name NOT LIKE '\_sqlx%'"#
        )
        .fetch_all(pool)
        .await
        .unwrap()
    }

    #[sqlx::test(migrator = "MIGRATIONS")]
    async fn no_column_can_hold_a_secret_of_the_wallet(pool: PgPool) {
        let words = [
            "mnemonic", "phrase", "password", "private", "secret", "seed", "vault", "entropy",
            "key",
        ];
        let columns = columns(&pool).await;

        assert!(
            columns.contains(&"users.address".to_owned()),
            "found no columns"
        );
        for column in &columns {
            assert!(
                !words.iter().any(|word| column.contains(word)),
                "{column} must not exist"
            );
        }
        // Bytes without a fixed length could hold anything, so each of them needs a reason.
        let open_ended = sqlx::query_scalar!(
            r#"SELECT c.table_name || '.' || c.column_name AS "name!" FROM information_schema.columns c
               WHERE c.table_schema = 'public' AND c.table_name NOT LIKE '\_sqlx%' AND c.data_type = 'bytea'
               AND NOT EXISTS (
                   SELECT FROM pg_constraint
                   WHERE conrelid = c.table_name::regclass AND contype = 'c'
                   AND pg_get_constraintdef(oid) LIKE '%octet_length(' || c.column_name || ') = %'
               ) AND NOT EXISTS (
                   SELECT FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
                   WHERE k.conrelid = c.table_name::regclass AND k.contype = 'f' AND a.attname = c.column_name
               )
               ORDER BY 1"#
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        // The second is a picture that this server has drawn itself. The others are encrypted by the wallet, see
        // docs/decisions/0015 and 0027.
        assert_eq!(
            open_ended,
            [
                "connected_dapps.contents",
                "nft_metadata.picture",
                "wallet_metadata.contents"
            ]
        );
    }

    #[sqlx::test(migrator = "MIGRATIONS")]
    async fn nothing_is_left_of_somebody_who_leaves(pool: PgPool) {
        fill_in(&pool, &crate::networks::known()).await.unwrap();
        sqlx::raw_sql(
            r"INSERT INTO users (id, address) VALUES ('00000000-0000-0000-0000-000000000001', decode(repeat('11', 20), 'hex'));
              INSERT INTO accounts SELECT address, id FROM users;
              INSERT INTO user_sessions SELECT id, id, decode(repeat('22', 32), 'hex'), now(), now() + '1 day' FROM users;
              INSERT INTO wallet_metadata SELECT id, 1, '\x00' FROM users;
              INSERT INTO connected_dapps SELECT id, id, 1, '\x00' FROM users;
              INSERT INTO notification_preferences SELECT id FROM users;
              INSERT INTO audit_events SELECT id, id, 'signed_in' FROM users;
              INSERT INTO transactions SELECT address, 1, decode(repeat('33', 32), 'hex'), 'pending' FROM users;
              INSERT INTO token_transfers SELECT address, 1, 5, now(), 0, NULL, NULL, NULL, address, 1 FROM users;
              INSERT INTO token_approvals SELECT address, 1, address, address, 5, now() FROM users;
              INSERT INTO native_balances SELECT address, 1, 5, 1 FROM users;
              INSERT INTO nft_metadata SELECT address, 1, address, 1, 'erc721', '', '', '', '[]', true FROM users;",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query!("DELETE FROM users")
            .execute(&pool)
            .await
            .unwrap();

        let left = sqlx::query_scalar!(
            r#"SELECT (SELECT count(*) FROM accounts) + (SELECT count(*) FROM user_sessions)
                    + (SELECT count(*) FROM wallet_metadata) + (SELECT count(*) FROM connected_dapps)
                    + (SELECT count(*) FROM notification_preferences)
                    + (SELECT count(*) FROM transactions) + (SELECT count(*) FROM token_transfers)
                    + (SELECT count(*) FROM token_approvals) + (SELECT count(*) FROM native_balances)
                    + (SELECT count(*) FROM nft_metadata)
                    + (SELECT count(*) FROM audit_events WHERE user_id IS NOT NULL) AS "left!""#
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(left, 0);
    }

    #[sqlx::test(migrator = "MIGRATIONS")]
    async fn a_payment_has_to_belong_to_its_account(pool: PgPool) {
        fill_in(&pool, &crate::networks::known()).await.unwrap();
        sqlx::raw_sql(
            "INSERT INTO users (id, address) VALUES ('00000000-0000-0000-0000-000000000001', decode(repeat('11', 20), 'hex'));
             INSERT INTO accounts SELECT address, id FROM users;",
        )
        .execute(&pool)
        .await
        .unwrap();
        for (sender, recipient, fits) in [
            ("11", "22", true),
            ("22", "11", true),
            ("", "11", true),
            ("22", "22", false),
            ("", "22", false),
        ] {
            let result = sqlx::query!(
                "INSERT INTO token_transfers (account, chain_id, block_number, block_time, position, sender, recipient, amount)
                 SELECT address, 1, 5, now(), 0, decode(nullif(repeat($1, 20), ''), 'hex'), decode(repeat($2, 20), 'hex'), 1
                 FROM accounts ON CONFLICT DO NOTHING",
                sender,
                recipient
            )
            .execute(&pool)
            .await;

            assert_eq!(result.is_ok(), fits, "from {sender:?} to {recipient:?}");
        }
    }
}
