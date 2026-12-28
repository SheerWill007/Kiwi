# Kiwi Wallet

A non-custodial wallet for Ethereum-compatible networks. The browser extension is the main product, and
the web app comes second.

> **Early build.** There are no wallet features yet, so nothing here can hold funds. Kiwi has not been
> audited. The [plan](docs/plan.md) shows what is finished and what comes next.

## What is here

| Folder                       | What it holds                                   | Today                       |
| ---------------------------- | ----------------------------------------------- | --------------------------- |
| `apps/extension`             | Browser extension                               | One information page        |
| `apps/web`                   | Web app                                         | One information page        |
| `packages/wallet-core`       | Keys, encryption, signing. No network access    | Boundary rules, no code yet |
| `packages/blockchain-sdk`    | Networks, balances, fees, broadcasting. No keys | Boundary rules, no code yet |
| `packages/shared-types`      | Types generated from the Rust API               | Working                     |
| `packages/ui`                | Design tokens and shared screens                | Working, small              |
| `backend/rust-api`           | Optional services                               | Health check only           |
| `backend/blockchain-indexer` | Optional indexer                                | Not started                 |
| `contracts`                  | Optional smart contracts                        | Toolchain only              |
| `database/migrations`        | Database schema                                 | Not started                 |
| `infrastructure`             | nginx and Docker Compose                        | Serves the web app          |
| `scripts`                    | Lint rules and checks                           | Working                     |

## Run it

You need [Node.js](https://nodejs.org) 24.15 or newer in the 24 series, and [pnpm](https://pnpm.io).
pnpm switches to the version this project uses by itself.

```sh
pnpm install
```

**Web app:** `pnpm dev`, then open http://localhost:5173.

**Extension:** `pnpm build`, then open `chrome://extensions`, switch on Developer mode, choose "Load
unpacked" and pick `apps/extension/dist`.

**API** (needs [Rust](https://rustup.rs)):

```sh
cd backend
cargo run
```

Then open http://127.0.0.1:8080/api/v1/health.

On Windows without Visual Studio, choose this toolchain once, before the first build:

```sh
rustup set default-host x86_64-pc-windows-gnullvm
```

**Contracts** (needs [Foundry](https://getfoundry.sh) 1.11): `cd contracts`, then `forge test`.

**Web app behind the real security headers** (needs Docker):

```sh
pnpm build
docker compose --file infrastructure/docker/compose.yaml up
```

Then open http://localhost:8000.

## Check it

| Part              | Commands                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------- |
| Apps and packages | `pnpm check` and `pnpm build`                                                                |
| Backend           | In `backend`: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` |
| Contracts         | In `contracts`: `forge fmt --check`, `forge test`                                            |

After changing the API, regenerate its types as described in
[decision 0005](docs/decisions/0005-api-types.md).

## Read more

- [Architecture](docs/architecture.md)
- [Security model](docs/security-model.md)
- [Threat model](docs/threat-model.md)
- [Plan](docs/plan.md)
- [Decisions](docs/decisions/README.md)

## Security

Found a vulnerability? Please open a private security advisory on this repository, not a public issue.

## Licence

MIT
