# Plan

Work happens in twelve phases. Each one ends with its own tests, a report and a review before the next
one starts. A feature stays out of the interface until it works.

| Phase | Scope                                          | Finished when                                                                         | Status      |
| ----- | ---------------------------------------------- | ------------------------------------------------------------------------------------- | ----------- |
| 1     | Architecture, threat model, monorepo           | Both apps build, boundaries are enforced and tested, API type drift fails CI          | Done        |
| 2     | Wallet cryptography                            | Official BIP-39, BIP-32 and signing vectors pass, vault rejects tampering             | In review   |
| 3     | Create, import, encrypt, lock, manage accounts | A wallet can be created, backed up, locked and restored in both apps                  | Not started |
| 4     | RPC connections and networks                   | Seven networks work, a wrong chain ID is refused, fallbacks take over                 | Not started |
| 5     | Balances, send, receive, history               | A real Sepolia transfer works end to end, including speed-up and cancel               | Not started |
| 6     | Rust backend, database, indexer                | Wallet works the same with the backend off, no secret-bearing column or endpoint      | Not started |
| 7     | Browser extension and provider                 | Test dApps connect, permissions hold per origin, service worker restarts lose nothing | Not started |
| 8     | NFTs                                           | Hostile metadata cannot run code or load remote content                               | Not started |
| 9     | WalletConnect and dApp permissions             | Sessions follow the same permission rules as the extension                            | Not started |
| 10    | Smart contracts and account abstraction        | Unit, fuzz and invariant tests pass, Sepolia deployment only                          | Not started |
| 11    | Swaps, bridges, buying                         | Hidden without a provider, exact-amount approvals by default                          | Not started |
| 12    | Security review, end-to-end tests, deployment  | Every threat has a test or a written, accepted risk                                   | Not started |

The extension has a popup from Phase 1, and both apps share their screens. Wallet features therefore
reach the extension from Phase 3 onwards. Phase 7 adds what dApps need: the provider, the content
script, the service worker and the approval windows.

## Rules for every phase

- A dependency is added in the phase that first uses it, never earlier.
- Anything not finished is listed as not finished.
- The threat model is updated, and each new defence has a test.

## Open decisions

| Decision                                                                                                                                          | Needed before |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Should the web app hold keys at all, or only connect to the extension?                                                                            | Phase 3       |
| Should import also look for accounts made by Kiwi 3.0? It used a different derivation path (see below)                                            | Phase 3       |
| Which public RPC endpoints should be the defaults? Anything in the frontend is public, so no private API keys                                     | Phase 4       |
| When should kiwiwallet.vercel.app switch from Kiwi 3.0 to the new web app? (see below)                                                            | Phase 12      |
| How strong must a new password be? `wallet-core` refuses fewer than 8 characters                                                                  | Phase 3       |
| Keep Argon2id in plain JavaScript, or allow WebAssembly for faster unlocking? See [decision 0004](decisions/0004-argon2id-without-webassembly.md) | Phase 3       |

### The live site

kiwiwallet.vercel.app still shows Kiwi 3.0. `vercel.json` switches off deployments from `main`, so a merge
does not replace it with an app that has no wallet features yet. Other branches still get a preview. To put
the new web app live, remove the `git` setting from `vercel.json`.

### Accounts made by Kiwi 3.0

Kiwi 3.0 derived Ethereum accounts at `m/44'/60'/n'/0/0`, starting at `n = 1`. The standard path is
`m/44'/60'/0'/0/n`, starting at `n = 0`. No account from Kiwi 3.0 appears when its phrase is imported
into a standard wallet, including this one. The funds are not lost, but the user needs a wallet that
accepts a custom path. Until this is decided, treat it as a known gap.
