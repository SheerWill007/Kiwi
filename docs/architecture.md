# Architecture

Kiwi Wallet is a non-custodial wallet for Ethereum-compatible networks. This page describes how it
is put together. [security-model.md](security-model.md) covers what is protected and how,
[threat-model.md](threat-model.md) covers what can go wrong, and [plan.md](plan.md) says what exists
today.

Most of what follows is design, not finished code. The plan shows how far the build has got.

## Three separate parts

| Part          | Needed to create, sign and send? | What it is for                                     |
| ------------- | -------------------------------- | -------------------------------------------------- |
| **Wallet**    | Yes                              | Runs entirely on the user's device                 |
| **Backend**   | No                               | Prices, history, metadata, notifications           |
| **Contracts** | No                               | Smart accounts, multisig, recovery, token registry |

If the backend is switched off, the wallet still creates accounts, signs and sends. It shows "price
unavailable" and lists only the transactions it sent itself.

## Packages

```mermaid
flowchart TD
  ext[apps/extension] --> ui[packages/ui]
  web[apps/web] --> ui
  ext --> core[packages/wallet-core]
  web --> core
  ext --> sdk[packages/blockchain-sdk]
  web --> sdk
  ui --> types[packages/shared-types]
  core --> types
  sdk --> types
  api[backend/rust-api] -. generates .-> types
```

| Package          | Job                                                     | Must never                                 |
| ---------------- | ------------------------------------------------------- | ------------------------------------------ |
| `wallet-core`    | Phrases, keys, vault encryption, signing                | Touch the network, storage, DOM or browser |
| `blockchain-sdk` | Networks, balances, fees, simulation, broadcasting      | Receive, hold or derive a key              |
| `ui`             | Design tokens, components, shared screens               | Import `wallet-core` or `blockchain-sdk`   |
| `shared-types`   | API types generated from the Rust API, shared contracts | Contain behaviour                          |
| `apps/*`         | Wire the packages together for one platform             | Contain wallet logic of their own          |

Lint enforces what each package may import, and tests check that it does. `wallet-core` has extra rules,
described in [decision 0002](decisions/0002-wallet-core-boundary.md). Keeping behaviour out of
`shared-types` and wallet logic out of the apps is left to review.

`ui` never calls `wallet-core` directly. Screens talk to an interface that each app implements: the
extension forwards calls to its service worker, and the web app forwards them to a dedicated worker.
That keeps keys out of the page that draws the interface.

## Where code runs

### Extension (main product)

| Context           | Trust     | Role                                                                         |
| ----------------- | --------- | ---------------------------------------------------------------------------- |
| Injected provider | Untrusted | Offers EIP-1193 and EIP-6963 to the page. Holds nothing                      |
| Content script    | Low       | Relays messages between the page and the service worker. Holds nothing       |
| Service worker    | Trusted   | Runs `wallet-core` and `blockchain-sdk`, stores permissions, queues requests |
| Popup, approvals  | Trusted   | Draws screens, collects the password and the user's decisions                |

The browser can stop the service worker at any moment. Everything needed to continue is kept outside
its memory: the encrypted vault in `storage.local`, and the unlocked data key and pending requests in
`storage.session`, which is held in memory and not written to disk.

### Web app (secondary)

The same screens, served as static files. Whoever controls the web server can change the code it
sends, so the web app can never be as safe as the extension. `wallet-core` runs in a dedicated worker
that is served with its own policy blocking all network access. Whether the web app should hold keys
at all is an [open decision](plan.md#open-decisions).

## Data flow

### Creating and unlocking

```mermaid
sequenceDiagram
  actor User
  participant UI
  participant Core as wallet-core
  participant Store as Device storage
  User->>UI: Choose a password
  UI->>Core: Create wallet
  Core->>Core: Random phrase, random data key
  Core->>Core: Argon2id(password) gives the wrapping key
  Core->>Core: Wrap the data key, encrypt the vault with it
  Core-->>UI: Phrase, shown once for backup
  Core->>Store: Ciphertext only
```

Unlocking runs the same steps in reverse. The password is dropped as soon as Argon2id has used it.

### Sending

```mermaid
sequenceDiagram
  actor User
  participant UI
  participant SDK as blockchain-sdk
  participant Core as wallet-core
  participant RPC as RPC node
  User->>UI: Recipient, token, amount
  UI->>SDK: Prepare
  SDK->>RPC: Chain ID, nonce, fees, gas, simulation
  SDK-->>UI: Prepared transaction (frozen)
  UI->>User: Summary drawn from that object
  User->>UI: Approve
  UI->>Core: Sign the same object
  Core-->>SDK: Signed bytes
  SDK->>RPC: Broadcast
  SDK->>SDK: Compare the returned hash with our own, then track
```

What the user sees and what gets signed come from one frozen object. Nothing can be edited between
approval and signing, and `wallet-core` checks the chain ID and sender again before it signs.

### dApp request

```mermaid
sequenceDiagram
  participant Page as Web page
  participant CS as Content script
  participant SW as Service worker
  actor User
  Page->>CS: Request
  CS->>SW: Relay
  SW->>SW: Read the origin from the browser, validate, check permission
  SW->>SW: Save to the pending queue
  SW->>User: Approval window: site, account, network, effect
  User->>SW: Approve or reject
  SW-->>CS: Result
  CS-->>Page: Result
```

The page can claim to be any site it likes. The service worker ignores that claim and uses the origin
the browser reports.

### Optional backend

The backend answers with display data only. Nothing it returns can change what gets signed, and no
endpoint accepts a recovery phrase, private key or wallet password.

## API types

The Rust API is the source of truth. It writes `backend/rust-api/openapi.json`, and
`packages/shared-types` generates TypeScript from that file. Both files are committed, and CI fails if
either is out of date. See [decision 0005](decisions/0005-api-types.md).
