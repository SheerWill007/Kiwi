# blockchain-sdk

Everything that talks to a blockchain. So far that is networks, servers and fees. Phase 5 adds balances, sending
and history. It never handles a key.

| File             | What it does                                                              |
| ---------------- | ------------------------------------------------------------------------- |
| `networks.ts`    | The built-in networks and their servers. A new network is one entry here  |
| `settings.ts`    | What the user can change: the network in use, own servers, added networks |
| `connections.ts` | Checks the chain ID of a server, and goes to the next one if it fails     |
| `request.ts`     | The only place that calls `fetch`                                         |
| `read.ts`        | Turns answers into values, and refuses everything else                    |
| `fees.ts`        | What a transfer costs, including the data that Optimism and Base pay for  |

## Rules

- **Servers can lie.** No answer is used before a function from `read.ts` has checked it.
- **One company at a time.** The second server is asked only when the first one fails, and a user's own server is
  used alone. [Decision 0010](../../docs/decisions/0010-default-servers.md) explains why.
- **No key libraries, and none of viem's network code.** Lint limits the imports to the list in
  `scripts/eslint/boundaries.js`.

## Tests

`pnpm exec vitest run --project blockchain-sdk` starts servers on this computer that misbehave on purpose.
`pnpm test:servers` asks the real ones.
