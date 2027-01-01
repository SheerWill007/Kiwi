# Architecture

Kiwi Wallet is a non-custodial wallet for Ethereum-compatible networks. This page describes how it
is put together. [security-model.md](security-model.md) covers what is protected and how,
[threat-model.md](threat-model.md) covers what can go wrong, and [plan.md](plan.md) says what exists
today.

Parts of what follows are design, not finished code. The plan shows how far the build has got.

## Three separate parts

| Part          | Needed to create, sign and send? | What it is for                                     |
| ------------- | -------------------------------- | -------------------------------------------------- |
| **Wallet**    | Yes                              | Runs entirely on the user's device                 |
| **Backend**   | No                               | Prices, incoming payments, permissions, NFTs, sync |
| **Contracts** | No                               | Accounts for savings, multisig, list of tokens     |

Without the backend, the wallet still creates accounts, signs and sends. It then lists only the transactions it sent
itself, shows only the NFTs that were added by hand, and no values. Nobody runs a public backend yet, so this is how
Kiwi works unless the user enters the address of a server.

## Packages

```mermaid
flowchart TD
  ext[apps/extension] --> ui[packages/ui]
  web[apps/web] --> ui
  ext --> core[packages/wallet-core]
  ext --> sdk[packages/blockchain-sdk]
  ext --> wc[packages/walletconnect]
  web --> sdk
  ui --> types[packages/shared-types]
  core --> types
  sdk --> types
  wc --> types
  api[backend/rust-api] -. generates .-> types
  api --> common[backend/common]
  indexer[backend/blockchain-indexer] --> common
```

| Package          | Job                                                     | Must never                                           |
| ---------------- | ------------------------------------------------------- | ---------------------------------------------------- |
| `wallet-core`    | Phrases, keys, vault encryption, signing                | Touch the network, storage, DOM or browser           |
| `blockchain-sdk` | Networks, balances, fees, simulation, broadcasting      | Receive, hold or derive a key                        |
| `walletconnect`  | Talks to apps outside the browser, through a relay      | See a key of an account, or keep anything            |
| `ui`             | Design tokens and components                            | Import `wallet-core` or `blockchain-sdk`             |
| `shared-types`   | API types generated from the Rust API, shared contracts | Contain behaviour                                    |
| `apps/*`         | Wire the packages together for one platform             | Contain wallet logic of their own                    |
| `backend/*`      | Read public data for accounts that signed in            | Receive a secret, or a request with an address in it |

Lint enforces what each package may import, and tests check that it does. `wallet-core` has extra rules,
described in [decision 0002](decisions/0002-wallet-core-boundary.md). Keeping behaviour out of
`shared-types` and wallet logic out of the apps is left to review.

Only the extension's service worker calls `wallet-core`, `blockchain-sdk` and `walletconnect`. The pages that draw the interface
send it requests and get back names, addresses and amounts. That keeps keys out of them, except for a phrase or key that
the user asked to see. The pages cannot connect to anything themselves.

## Where code runs

### Extension (main product)

| Context                    | Trust     | Role                                                                         |
| -------------------------- | --------- | ---------------------------------------------------------------------------- |
| Injected provider          | Untrusted | Offers EIP-1193 and EIP-6963 to the page. Holds nothing                      |
| Content script             | Low       | Relays messages between the page and the service worker. Holds nothing       |
| Service worker             | Trusted   | Runs `wallet-core` and `blockchain-sdk`, stores permissions, queues requests |
| Popup, full tab, approvals | Trusted   | Draws screens, collects the password and the user's decisions                |

The browser can stop the service worker at any moment. Everything needed to continue is kept outside
its memory: the encrypted vault in `storage.local`, and the unlocked data key and what waits for approval in
`storage.session`, which is held in memory and not written to disk.
[Decision 0008](decisions/0008-how-the-extension-keeps-a-wallet-open.md) has the details.

### Web app (secondary)

Static files, without any keys. Whoever controls the web server can change the code it sends, so nobody
should type a phrase or a password there. The web app connects to the extension like any other site, shows balances,
and asks for transactions in the extension's approval window. It cannot connect to anything else. See decisions
[0007](decisions/0007-keys-only-in-the-extension.md) and [0021](decisions/0021-the-web-app-is-an-ordinary-website.md).

## Data flow

### Creating and unlocking

```mermaid
sequenceDiagram
  actor User
  participant Page
  participant SW as Service worker
  participant Core as wallet-core
  participant Store as Chrome's storage
  User->>Page: Choose a password
  Page->>SW: Create a wallet with this password
  SW->>Core: Create wallet
  Core->>Core: Random phrase, random data key
  Core->>Core: Argon2id(password) gives the wrapping key
  Core->>Core: Wrap the data key, encrypt the vault with it
  Core-->>SW: Encrypted vault, data key, phrase
  SW->>Store: Vault to disk, data key to memory only
  SW-->>Page: Phrase, to write down
```

Unlocking runs the same steps in reverse. The password is dropped as soon as Argon2id has used it.

### Sending

```mermaid
sequenceDiagram
  actor User
  participant Page
  participant SW as Service worker
  participant RPC as RPC node
  User->>Page: Recipient, token, amount
  Page->>SW: Prepare
  SW->>RPC: Balance, nonce, fees, gas, simulation
  SW->>SW: Finish the transaction, keep it in memory
  SW-->>Page: Summary and warnings, read from that transaction
  Page->>User: Shows both
  User->>Page: Approve
  Page->>SW: Approve the one with this ID
  SW->>SW: Sign it with wallet-core, store it encrypted
  SW->>RPC: Broadcast, compare the returned hash with our own
  SW-->>Page: Transaction ID
  loop Until it is in a block
    Page->>SW: Follow it
    SW->>RPC: What became of it? If it was lost, send it again
  end
```

What the user sees and what gets signed come from one finished transaction. The page never gets it and cannot
change it, and `wallet-core` checks the chain ID and sender again before it signs.
[Decision 0012](decisions/0012-from-a-wish-to-a-confirmed-transfer.md) has the details.

### dApp request

```mermaid
sequenceDiagram
  participant Page as Web page
  participant CS as Relay beside the page
  participant SW as Service worker
  participant RPC as RPC node
  actor User
  Page->>CS: Request, through the provider
  CS->>SW: The same, with an ID
  SW->>SW: Read the origin from the browser, validate, check permission
  SW->>SW: Keep it in memory
  SW-->>CS: Somebody has to decide
  SW->>User: Kiwi's own window: site, account, network
  SW->>RPC: Try the transaction out
  SW->>User: What leaves, what arrives, who may take something later
  User->>SW: Yes or no
  SW->>SW: Sign, keep the answer until it has arrived
  SW-->>CS: Answer
  CS-->>Page: Answer
```

The page can claim to be any site it likes. The service worker ignores that claim and uses the origin
the browser reports. Questions that only read something get their answer at once, without a window.
Decisions [0017](decisions/0017-how-websites-talk-to-kiwi.md), [0018](decisions/0018-what-a-website-may-do.md) and
[0019](decisions/0019-what-the-user-sees-before-a-yes.md) have the details.

### App outside the browser

```mermaid
sequenceDiagram
  actor User
  participant App
  participant Relay as Relay of WalletConnect
  participant SW as Service worker
  App->>User: Link with a key for one question
  User->>SW: Pastes the link
  SW->>Relay: Whatever comes for this key, please
  App->>Relay: May I connect? (encrypted)
  Relay->>SW: The same
  SW->>User: Kiwi's own window: who it says it is, which networks
  User->>SW: Yes, with this account
  SW->>SW: Agree on a new key, store the connection encrypted
  SW->>Relay: Yes, and what the app may use (encrypted)
  Relay->>App: The same
  loop Until one of them ends it, or about a week after the last yes
    App->>Relay: Request (encrypted)
    Relay->>SW: The same
    SW->>User: Like the request of a website
    User->>SW: Yes or no
    SW->>Relay: Answer (encrypted)
    Relay->>App: The same
  end
```

From the moment that a request is open, it goes the same way as the request of a website, with the same rules. Only
nobody can say who the app is. Decisions [0025](decisions/0025-a-walletconnect-client-of-our-own.md) and
[0026](decisions/0026-apps-outside-the-browser.md) have the details.

### Optional backend

```mermaid
sequenceDiagram
  participant SW as Service worker
  participant API as rust-api
  participant DB as PostgreSQL and Redis
  participant Indexer as blockchain-indexer
  participant RPC as RPC node
  SW->>API: A code for signing in
  API-->>SW: Works once, for five minutes
  SW->>SW: Write the text around it, sign it as this account
  SW->>API: Signature
  API->>DB: This account signed in, hash of its session
  API-->>SW: Session, kept in the encrypted vault
  loop Every 12 seconds
    Indexer->>RPC: Events and balances of connected accounts
    Indexer->>DB: New payments and permissions
  end
  DB-->>API: There is something new
  API-->>SW: There is something new (WebSocket)
  SW->>API: Payments of my account
  API-->>SW: The list
```

The backend answers with display data only. Nothing it returns can change what gets signed, and no
endpoint accepts a recovery phrase, private key or wallet password. The user decides for every account whether it
connects. [Decision 0014](decisions/0014-the-optional-server.md) covers what the server may know,
[0015](decisions/0015-names-on-several-devices.md) the encrypted exchange of names between devices,
[0027](decisions/0027-connections-on-other-devices.md) that of connections, and
[0016](decisions/0016-how-the-server-finds-payments.md) how the indexer works.

### NFTs

```mermaid
sequenceDiagram
  participant Page
  participant SW as Service worker
  participant API as rust-api
  participant Alchemy
  participant RPC as RPC node
  Page->>SW: Gallery
  SW->>API: NFTs of my account
  API->>Alchemy: What does this address own? (key of the operator)
  Alchemy-->>API: List, with addresses of copies
  API-->>SW: Words as text, and whether there is a picture
  SW->>RPC: Whose are these, says each contract
  SW-->>Page: What is confirmed, and apart from it what nobody vouches for
  Page->>SW: Picture of one that is in view
  SW->>API: The same
  API->>Alchemy: Copy of the picture
  API->>API: Decode it, make it small, draw a new JPEG
  API-->>SW: JPEG
  SW-->>Page: JPEG, painted on a canvas
```

Nobody in this picture talks to whoever made the NFT. Without the server, only what the user has added by hand is there,
and the page gets its words from the contract. Decisions [0022](decisions/0022-where-nfts-come-from.md),
[0023](decisions/0023-pictures-of-nfts-are-painted-again.md) and
[0024](decisions/0024-unknown-collections-wait-outside.md) have the details.

### Account for savings

This one is a contract, and nothing in the wallet uses it yet. An ordinary account never needs it.

```mermaid
flowchart LR
  key[Key of the owner] -- signed operation --> ep[EntryPoint 0.9]
  key -- direct call --> account[KiwiAccount]
  ep --> account
  account -- payment within the limits --> now[At once]
  account -- everything else --> announced[Announced] -- three days --> later[Executed]
  key -- at any time --> stop[Cancelled]
  announced --> stop
  guardians[Guardians] -- more than half --> recovery[Recovery] -- seven days --> owner[New owner]
  key -- unless every guardian agrees --> stop
  recovery --> stop
```

A thief with the key gets no more than the limits, if the owner or the guardians react within three days. Decisions
[0029](decisions/0029-an-account-for-savings.md) and [0030](decisions/0030-who-has-the-last-word.md) have the details,
[0031](decisions/0031-approvals-on-the-blockchain.md) covers the multisig and the list of tokens, and
[contracts/README.md](../contracts/README.md) says how to work on them.

## API types

The Rust API is the source of truth. It writes `backend/rust-api/openapi.json`, and
`packages/shared-types` generates TypeScript from that file. Both files are committed, and CI fails if
either is out of date. See [decision 0005](decisions/0005-api-types.md).
