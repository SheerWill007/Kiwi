# walletconnect

Talks to apps that are not in this browser, through the relay of WalletConnect. It knows the protocol and nothing else: it
has no key of an account, stores nothing, and decides nothing.

| File            | What it does                                                              |
| --------------- | ------------------------------------------------------------------------- |
| `link.ts`       | Reads the link that an app shows as a QR code                             |
| `channel.ts`    | Agrees on a key with an app, and encrypts what the two say to each other  |
| `incoming.ts`   | Turns what an app says into something that Kiwi knows, or refuses it      |
| `outgoing.ts`   | Everything that Kiwi says to an app                                       |
| `relay.ts`      | The connection to the relay. One of two files that reach a server         |
| `relay-name.ts` | The name of this wallet for the relay, and the proof that it is the owner |
| `hint.ts`       | Where WalletConnect's server has seen an app. The other such file         |
| `encoding.ts`   | Base64, Base58 and JSON                                                   |

What the wallet does with all this is in `apps/extension/src/background`: `linked-apps.ts`, `linked-line.ts` and
`linked-settings.ts`.

## Rules

- **Apps can say anything.** Nothing from an envelope is used before `readIncoming` has checked it.
- **Nobody knows who an app is.** What it says about itself stays its own words, also on the screen.
- **Nothing is remembered here.** The browser can stop the service worker at any moment, so the wallet stores what
  matters, before anybody hears about it.
- **No package of WalletConnect or Reown.** Their latest versions have a licence that does not fit, and lint refuses them.
  [Decision 0025](../../docs/decisions/0025-a-walletconnect-client-of-our-own.md) has the reasons.

The protocol is described at [specs.walletconnect.com](https://specs.walletconnect.com).

## Tests

`pnpm exec vitest run --project walletconnect` uses a relay and an app of our own. `test/fake-app.ts` follows the
specification and is not made of this package's messages, so that a mistake cannot hide on both sides.
