# Plan

Work happens in twelve phases. Each one ends with its own tests, a report and a review before the next
one starts. A feature stays out of the interface until it works.

| Phase | Scope                                          | Finished when                                                                         | Status      |
| ----- | ---------------------------------------------- | ------------------------------------------------------------------------------------- | ----------- |
| 1     | Architecture, threat model, monorepo           | Both apps build, boundaries are enforced and tested, API type drift fails CI          | Done        |
| 2     | Wallet cryptography                            | Official BIP-39, BIP-32 and signing vectors pass, vault rejects tampering             | Done        |
| 3     | Create, import, encrypt, lock, manage accounts | A wallet can be created, backed up, locked and restored in the extension              | Done        |
| 4     | RPC connections and networks                   | Seven networks work, a wrong chain ID is refused, fallbacks take over                 | Done        |
| 5     | Balances, send, receive, history               | A real Sepolia transfer works end to end, including speed-up and cancel               | Almost done |
| 6     | Rust backend, database, indexer                | Wallet works the same with the backend off, no secret-bearing column or endpoint      | Done        |
| 7     | Browser extension and provider                 | Test dApps connect, permissions hold per origin, service worker restarts lose nothing | Done        |
| 8     | NFTs                                           | Hostile metadata cannot run code or load remote content                               | Done        |
| 9     | WalletConnect and dApp permissions             | Sessions follow the same permission rules as the extension                            | Done        |
| 10    | Smart contracts and account abstraction        | Unit, fuzz and invariant tests pass, Sepolia deployment only                          | In review   |
| 11    | Swaps, bridges, buying                         | Hidden without a provider, exact-amount approvals by default                          | Not started |
| 12    | Security review, end-to-end tests, deployment  | Every threat has a test or a written, accepted risk                                   | Not started |

**Still open in Phase 5:** the transfer on Sepolia itself, because it needs test money from a faucet. Until then, the
proof is a real node on our own computer, copies of all seven networks, and transfers that were prepared but not
sent on the live ones.

**Not part of Phase 6:** a public server of Kiwi, and a container image to run one, belong to deployment in Phase 12. Until
then, whoever wants the optional services runs [their own server](../backend/README.md).

**Not part of Phase 7:** a list of dangerous websites, tokens that a website adds to the wallet, several transactions in one
question, and wallets inside frames. [Decision 0018](decisions/0018-what-a-website-may-do.md) and
[0019](decisions/0019-what-the-user-sees-before-a-yes.md) say what that means. The proof on public networks waits for the
same test money as Phase 5.

**Not part of Phase 8:** animations, videos and sounds, prices of collections, and NFTs that arrive in the history. What
the user has added or hidden stays on one device.
The proof with Alchemy itself used the demo key from its documentation, which everybody shares: on 29 December 2026 the
finished extension showed what a public test account owns on all seven networks. A key of its own has not been tried
yet. Decisions [0022](decisions/0022-where-nfts-come-from.md) to
[0024](decisions/0024-unknown-collections-wait-outside.md) say what else that means.

**Not part of Phase 9:** reading the QR code of an app, connecting and signing in with a single question, payments and
messages through WalletConnect, and any network that is not for Ethereum accounts. WalletConnect needs a project ID, which
is free and which only a person can get. Without one it stays hidden. The background code has worked with WalletConnect's
real servers and a real website on 31 December 2026, but the finished extension has not: the public ID for tries does not
work for extensions. Decisions [0025](decisions/0025-a-walletconnect-client-of-our-own.md) to
[0028](decisions/0028-who-may-take-nfts.md) say what else that means.

**Not part of Phase 10:** the extension does not use the contracts, and nothing in Kiwi watches an account for savings yet.
Nobody has audited them, and they are not on any network. A person has to put them on Sepolia, because that needs an
address with test money. Decisions [0029](decisions/0029-an-account-for-savings.md) to
[0031](decisions/0031-approvals-on-the-blockchain.md) say what else that means.

## Rules for every phase

- A dependency is added in the phase that first uses it, never earlier.
- Anything not finished is listed as not finished.
- The threat model is updated, and each new defence has a test.

## Open decisions

| Decision                                                                               | Needed before |
| -------------------------------------------------------------------------------------- | ------------- |
| When should kiwiwallet.vercel.app switch from Kiwi 3.0 to the new web app? (see below) | Phase 12      |

### The live site

kiwiwallet.vercel.app still shows Kiwi 3.0. `vercel.json` switches off deployments from `main`, so a merge
does not replace it. The new web app needs the extension, and that is not in a store yet. Other branches still
get a preview. To put the new web app live, remove the `git` setting from `vercel.json`.

### Accounts made by Kiwi 3.0

Kiwi 3.0 derived Ethereum accounts at `m/44'/60'/n'/0/0` instead of the standard `m/44'/60'/0'/0/n`. It also
made a new phrase for every wallet but kept counting `n`, starting at 1. So the phrase of the second wallet
has just one account, and that account is number 2. Other wallets do not find it.

The extension lists the addresses for each number, and the user picks the one they recognise. If they ask for it,
Kiwi looks for the numbers that hold money. The server then sees that these addresses belong together, so the
screen says that first.
