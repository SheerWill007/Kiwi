# blockchain-sdk

Everything that talks to a server: networks, balances, tokens, fees, transfers from the first check to the last block,
and the optional server of Kiwi. It never handles a key.

| File                 | What it does                                                                |
| -------------------- | --------------------------------------------------------------------------- |
| `networks.ts`        | The built-in networks and their servers. A new network is one entry here    |
| `settings.ts`        | What the user can change: the network in use, own servers, added networks   |
| `server-address.ts`  | Checks the address of a server that the user typed                          |
| `connections.ts`     | Checks the chain ID of a server, and goes to the next one if it fails       |
| `request.ts`         | The only place that calls `fetch` or opens a `WebSocket`                    |
| `read.ts`            | Turns answers into values, and refuses everything else                      |
| `contracts.ts`       | Asks many contracts something in one request                                |
| `token-list.ts`      | The tokens that count as verified                                           |
| `tokens.ts`          | Balances, adding and hiding tokens, and names that imitate others           |
| `amounts.ts`         | Turns text into exact amounts and back, without rounding                    |
| `fees.ts`            | What a transaction costs, including the data that Optimism and Base pay for |
| `recipient.ts`       | Checks an address, and what to warn about                                   |
| `simulation.ts`      | Tries a transaction out without sending it                                  |
| `transfer.ts`        | Turns a wish into a finished transaction, or into one that replaces another |
| `calls.ts`           | Reads what a website wants to send, and says what a transaction is          |
| `effects.ts`         | What an account would have more or less after a transaction                 |
| `permits.ts`         | Signatures that give a permission or pay somebody                           |
| `reads.ts`           | Which questions websites may ask a node                                     |
| `nfts.ts`            | Collections, whose an item is, and sending one                              |
| `nft-metadata.ts`    | The words of an NFT, as plain text                                          |
| `nft-settings.ts`    | What the user has added to the gallery or taken out                         |
| `nft-permissions.ts` | Who may move NFTs, and taking that back                                     |
| `marketplaces.ts`    | The marketplaces that Kiwi asks about, and where their addresses are from   |
| `broadcast.ts`       | Sends a signed transaction, and finds out what became of it                 |
| `activity.ts`        | The list of what was sent                                                   |
| `services.ts`        | The optional server: prices, payments, permissions, news, encrypted names   |
| `sign-in.ts`         | The text that an account signs to connect there                             |

## Rules

- **Servers can lie.** No answer is used before a function from `read.ts` has checked it.
- **One company at a time.** The second server is asked only when the first one fails, and a user's own server is
  used alone. [Decision 0010](../../docs/decisions/0010-default-servers.md) explains why.
- **No key libraries, and none of viem's network code.** Lint limits the imports to the list in
  `scripts/eslint/boundaries.js`.
- **A summary comes from the finished transaction**, never from what the user typed. `describeTransaction` reads it.

## Tests

`pnpm exec vitest run --project blockchain-sdk` starts servers on this computer that misbehave on purpose.
`pnpm test:e2e` sends real transactions on a real node, which needs [Foundry](https://getfoundry.sh).
`pnpm test:servers` asks the real servers, and compares the token list with the contracts.
