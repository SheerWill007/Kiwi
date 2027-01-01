<div align="center">

<img src="apps/web/public/icon.svg" alt="" width="96" height="96" />

# Kiwi Wallet

A non-custodial wallet for Ethereum-compatible networks, built so that your keys never leave your device.

[![CI](https://github.com/SheerWill007/Kiwi/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/SheerWill007/Kiwi/actions/workflows/ci.yml)
[![CodeQL](https://github.com/SheerWill007/Kiwi/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/SheerWill007/Kiwi/actions/workflows/codeql.yml)

[Status](#status) | [Design](#design) | [Get started](#get-started) | [Checks](#checks) | [Documentation](#documentation)

</div>

> [!WARNING]
> **This is an early build. Don't keep money in it.** The extension can show balances and send, but it has not
> been audited. Try it with test money on Sepolia. Only the extension's import screen asks for a recovery
> phrase. If a website that looks like Kiwi does, close it.

Kiwi is a browser extension first and a web app second. Whoever runs a website can change its code at any
time, and that is a poor place to keep keys. The extension ships as a package instead.

## Status

The project is built in twelve phases. A feature stays out of the interface until it works.

**Here today**

- The extension creates, imports, backs up, locks and restores accounts.
- It shows balances, receives and sends. Every transfer is tried out first and shown in full before you approve
  it. You can speed up or cancel one that is still waiting.
- It connects to seven networks, to networks you add, and to your own server if you have one.
- It shows NFTs and sends them. The blockchain has to confirm that they are yours, and nothing is ever loaded from
  whoever made them.
- Websites can connect to it. Each one sees the single account that you choose. Every signature and every transaction
  needs your yes in Kiwi's own window, which first tries out what the transaction would do.
- Apps on a phone or in another browser can connect through WalletConnect, with the same rules. That needs a
  [project ID](#extension) of your own.
- It shows which marketplaces may take your NFTs, and takes such a permission back.
- The web app connects to the extension like any other website. It never holds keys.
- `wallet-core` creates recovery phrases, derives keys, encrypts a vault and signs.
- Lint, compiler settings and tests keep `wallet-core` away from the network.
- A strict content security policy covers both apps.
- An optional server adds prices, payments that arrive, permissions to spend tokens, a search for your NFTs, and
  encrypted names and connections for your other devices. It is off until you enter the address of one, and there is no
  public one yet.
- Optional smart contracts: an account for savings that a stolen key cannot empty at once, with guardians, and a multisig.
  The wallet does not use them yet, and they are for Sepolia only.
- The security model and threat model are written.

**Planned**

| Phase | Adds                                             |
| ----- | ------------------------------------------------ |
| 11    | Swaps, bridges and buying                        |
| 12    | Security review, end-to-end tests and deployment |

The [plan](docs/plan.md) lists what each phase must prove before the next one starts.

**Coming from Kiwi 3.0?** This is a new codebase, and [kiwiwallet.vercel.app](https://kiwiwallet.vercel.app)
still runs the old one. Kiwi 3.0 used a non-standard derivation path, so its accounts do not appear when you
import the phrase into a standard wallet. Your funds are not lost, and the new extension can find these accounts.
[Read the details](docs/plan.md#accounts-made-by-kiwi-30).

## Design

This is the target design. Parts of it are not built yet.

```mermaid
flowchart LR
  web[Web app<br/>no keys] -- asks to sign --> ext[Extension]
  ext --> core[wallet-core<br/>keys and signing]
  ext --> sdk[blockchain-sdk<br/>balances and broadcasting]
  sdk --> rpc[Blockchain nodes]
  ext -.-> api[Kiwi API<br/>optional]
```

- **Keys and the network stay apart.** `wallet-core` signs but cannot connect to anything.
  `blockchain-sdk` connects but never sees a key.
- **You sign what you saw.** The summary on screen and the signature come from the same frozen
  transaction.
- **The backend is optional.** It adds prices, incoming payments and notifications. Creating accounts, signing
  and sending work without it.
- **Backups stay with you.** Encrypted backups are files you keep. Kiwi never uploads them.

No software wallet can protect you from malware on your device. The
[security model](docs/security-model.md) covers this and the other limits.

### Project layout

| Folder                       | What it holds                                   | Today                      |
| ---------------------------- | ----------------------------------------------- | -------------------------- |
| `apps/extension`             | Browser extension, the main product             | Sending, NFTs and websites |
| `apps/web`                   | Web app, without keys                           | Balances and sending       |
| `packages/wallet-core`       | Keys, encryption, signing. No network access    | Working                    |
| `packages/blockchain-sdk`    | Networks, balances, fees, broadcasting. No keys | Working                    |
| `packages/walletconnect`     | Talks to apps outside the browser. No keys      | Working                    |
| `packages/ui`                | Design tokens and components                    | Working                    |
| `packages/shared-types`      | Types generated from the Rust API               | Working                    |
| `backend/rust-api`           | Optional services                               | Working                    |
| `backend/blockchain-indexer` | Optional indexer                                | Working                    |
| `contracts`                  | Optional smart contracts                        | Tested, not audited        |
| `database/migrations`        | Database schema                                 | Working                    |
| `infrastructure`             | nginx and Docker Compose                        | Web app, database, Redis   |
| `scripts`                    | Lint rules and project checks                   | Working                    |

**Built with** React, TypeScript, Vite and Tailwind CSS; Rust and Axum; Solidity, Foundry and OpenZeppelin.

## Get started

You need [Node.js](https://nodejs.org) 24.15 or a later 24 release, and [pnpm](https://pnpm.io). pnpm
switches to the version this project uses by itself.

```sh
git clone https://github.com/SheerWill007/Kiwi.git
cd Kiwi
pnpm install
```

The apps need no settings or API keys, except for WalletConnect.

### Extension

```sh
pnpm build
```

1. Open `chrome://extensions` in Chrome or another Chromium browser.
2. Switch on **Developer mode**.
3. Choose **Load unpacked** and pick the `apps/extension/dist` folder.

To rebuild after every change, run `pnpm dev:extension`. Then reload the extension to see the change.

For WalletConnect, get a free project ID at [dashboard.walletconnect.com](https://dashboard.walletconnect.com), and write
`KIWI_WALLETCONNECT_PROJECT_ID=…` into a file called `.env` in the main folder before you build. Without it, Kiwi hides
that part. The ID is public, and ends up in the extension.

### Web app

```sh
pnpm dev
```

Open http://localhost:5173.

To serve the built app with its production security headers, you also need Docker:

```sh
pnpm build
docker compose --file infrastructure/docker/compose.yaml up web
```

Open http://localhost:8000.

### Server (optional)

You need [Rust](https://rustup.rs), PostgreSQL and Redis. [backend/README.md](backend/README.md) shows how to run your
own server and connect the extension to it. [.env.example](.env.example) explains its settings.

<details>
<summary>Windows without Visual Studio</summary>

Choose this toolchain once, before the first build:

```sh
rustup set default-host x86_64-pc-windows-gnullvm
```

The backend also needs a few system libraries in a place where this toolchain finds them. This copies them from
Windows into a folder that git ignores:

```sh
node scripts/rust-on-windows.ts
```

</details>

### Contracts (optional)

You need [Foundry](https://getfoundry.sh) 1.11. [contracts/README.md](contracts/README.md) says what the contracts do, and
how to put them on Sepolia.

```sh
cd contracts
forge test
```

## Checks

Run these before opening a pull request. CI runs them too.

| Part              | Folder      | Commands                                                                       |
| ----------------- | ----------- | ------------------------------------------------------------------------------ |
| Apps and packages | Root        | `pnpm check` and `pnpm build`                                                  |
| Extension         | Root        | `pnpm test:e2e`, which needs Chrome and [Foundry](https://getfoundry.sh)       |
| Backend           | `backend`   | `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` |
| Both together     | Root        | `pnpm test:services`, which also needs PostgreSQL and Redis                    |
| Contracts         | `contracts` | `forge fmt --check`, `forge lint` and `forge test`                             |

[backend/README.md](backend/README.md#work-on-it) says what the tests of the backend need. CI also scans for secrets
and audits dependencies. `pnpm format` fixes formatting. `pnpm test:servers` asks the
public servers that Kiwi uses whether they still work, and compares its list of tokens with their contracts.

If you change the API, [regenerate its types](docs/decisions/0005-api-types.md). If you add a dependency,
read the [dependency policy](docs/decisions/0003-dependency-policy.md) first: versions must be at least three
days old.

## Documentation

- [Architecture](docs/architecture.md): the parts and how data moves between them
- [Security model](docs/security-model.md): what is protected, how, and what cannot be
- [Threat model](docs/threat-model.md): what could go wrong and the planned defences
- [Plan](docs/plan.md): phases, progress and open decisions
- [Decisions](docs/decisions/README.md): major choices and what they cost

## Security

Found a vulnerability? Please open a
[private security advisory](https://github.com/SheerWill007/Kiwi/security/advisories/new), not a public issue.

## Licence

MIT
