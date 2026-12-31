# The optional server

Prices, payments that arrive, permissions to spend tokens, NFTs, news, and a place for what the user's devices tell each
other, encrypted. Kiwi creates, signs and sends without it. There is no public server yet, so whoever wants these services runs this one.

It has not been audited, and it is meant for a few people. [Decision 0014](../docs/decisions/0014-the-optional-server.md)
says what it learns about them.

| Crate                | What it is                                                                           |
| -------------------- | ------------------------------------------------------------------------------------ |
| `rust-api`           | The API that wallets talk to: REST and WebSocket under `/api/v1`                     |
| `blockchain-indexer` | Looks for payments and permissions of connected accounts every 12 seconds            |
| `common`             | What both need: networks, nodes, database and Redis. `lists.json` comes from the app |

## Run it

You need [Rust](https://rustup.rs), PostgreSQL 19 and Redis 8. With Docker, this starts the last two:

```sh
docker compose --file infrastructure/docker/compose.yaml up --detach postgres redis
```

Then set the two addresses from [.env.example](../.env.example), and start both programs, each in its own window:

```sh
cd backend
cargo run --release --bin rust-api
cargo run --release --bin blockchain-indexer
```

In the extension, open **Settings**, then **Optional server**, and enter `http://127.0.0.1:8080`. From another
computer it needs `https://`, so put a proxy such as nginx in front and set `KIWI_PUBLIC_URL`.

`.env.example` explains every setting. Neither program reads the file by itself.

### NFTs

No node can say which NFTs an account owns, so the API asks [Alchemy](https://www.alchemy.com). Make a key there, set it
as `KIWI_ALCHEMY_KEY`, and start the API again. Without a key, the API answers that it does not look for NFTs, and the
rest works as before. The company then learns the addresses of the accounts that are connected to your server.
[Decision 0022](../docs/decisions/0022-where-nfts-come-from.md) says more about that and about the limits of its free
plan.

## Work on it

The tests need PostgreSQL and Redis. This starts both, empty and on free ports, and stops them afterwards:

```sh
cd backend
node ../scripts/services.ts cargo test
```

- It takes the programs from the folder `~/kiwi-dev`, and `scripts/services.ts` says where in it. If you use Docker,
  set `DATABASE_URL` and `REDIS_URL` instead, and run `cargo test` alone.
- The tests of the indexer use a real node, which needs [Foundry](https://getfoundry.sh).
- `cargo test -- --ignored` reads every price from the real networks.
- `pnpm test:services` uses the extension in real Chrome with both programs.

**After changing a query or a migration,** save the queries again. The build then needs no database:

```sh
cargo install sqlx-cli --version 0.9.1 --no-default-features --features postgres,native-tls
cargo sqlx prepare --workspace -- --all-targets
```

**After changing the API,** [generate its types](../docs/decisions/0005-api-types.md) again. **After changing the
networks or tokens of the wallet,** run `pnpm generate:lists`.

## Rules

- No request contains the address of an account, except the one that signs in.
- No column may hold a secret of a wallet, and nothing about a user may stay behind when they leave.
- Logs name a route and a status, never an address, a session or an address of a node.
- An answer of a node is checked like one from a stranger. The second node is asked only when the first one fails.
- Nothing is loaded from an address that somebody has written into an NFT. Pictures are drawn again before they leave.
