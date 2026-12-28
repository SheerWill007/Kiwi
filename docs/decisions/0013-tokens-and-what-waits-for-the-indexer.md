# 0013: Tokens, and what waits for the indexer

Status: accepted

## Context

Anybody can make a token with any name, and a list of tokens is a statement about whom to trust. Free servers answer
questions about one block. They do not answer "what did this account ever receive".

## Decision

- **Kiwi has its own short list**, in `packages/blockchain-sdk/src/token-list.ts`. Every address was compared with
  the contract and with a second source: the token list of Uniswap, CoinGecko, or the documents of the issuer.
  `pnpm test:servers` compares the list with the contracts again.
- **Everything else is unverified**, and says so wherever it appears. Users add a token by its address. Its name comes
  from the contract, without invisible characters and cut to a sensible length.
- **A name that looks like a known one is called out**, also with Cyrillic, Greek or Armenian letters, digits or
  signs. Sending such a token needs a tick first.
- **All token balances come in one request**, through the contract Multicall3, which exists on every built-in
  network. Only the account in use is asked about, so that a server does not learn which accounts belong together.
- **No prices.** The interface shows amounts and never a guess.

## Moved to Phase 6

All four exist since then. [0014](0014-the-optional-server.md) and [0016](0016-how-the-server-finds-payments.md) say how.

| What                                | Why it waits                                                               |
| ----------------------------------- | -------------------------------------------------------------------------- |
| Incoming payments in the history    | Free servers search only a few blocks at a time, or refuse. Needs an index |
| Viewing and revoking approvals      | Finding them needs the same index                                          |
| Prices and the value of a portfolio | Need a source of prices, which the backend asks                            |
| Token lists of other people         | Belong next to the metadata that the backend checks                        |

Until then, the history shows what the user sent with Kiwi, and says that incoming payments are missing.

## Cost

- The list is short, and adding a token to it takes an update of the extension.
- A new token stays unverified even if it is well known.
- Tokens the user owns but never added do not appear.
