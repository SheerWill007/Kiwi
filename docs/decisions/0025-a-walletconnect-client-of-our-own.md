# 0025: A WalletConnect client of our own

Status: accepted

## Context

[WalletConnect](https://specs.walletconnect.com) passes messages between apps and wallets that are not in the same
browser. The brief names Reown WalletKit for that. But since version 1.2.11 of September 2025, WalletKit is no longer
open source. Its [licence](https://github.com/reown-com/reown-walletkit-js/blob/main/LICENSE.md):

- is free only up to 500 users or 2.5 million calls a month. Beyond that, the wallet needs a paid contract,
- wants a notice and a copy of itself in every product,
- allows it only with Reown's own servers, and gives Reown the rights to every change.

It would also bring 79 packages into the service worker, next to the keys. Two of them fail
[our rules](0003-dependency-policy.md), because their latest versions were published in a less trusted way than the ones
before.

## Decision

- **`packages/walletconnect` is our own client,** written from the
  [specification](https://github.com/WalletConnect/walletconnect-specs), which has the MIT licence. It has about 850
  lines, and its cryptography comes from the libraries that Kiwi uses already.
- **It does what a wallet needs:** it follows a link, answers a question to connect, takes requests, and says when an
  account or a network changes, or when a connection ends.
- **It keeps nothing.** The wallet stores every connection in the encrypted vault, as
  [0026](0026-apps-outside-the-browser.md) describes.
- **Only two files reach a server:** `relay.ts` the one that passes messages on, and `hint.ts` the one that says where an
  app was seen. Lint keeps every other file away from the network, and the package away from the keys of accounts. No
  package of WalletConnect or Reown can be imported.
- **Whoever builds Kiwi needs a project ID.** WalletConnect gives it out for free at
  [dashboard.walletconnect.com](https://dashboard.walletconnect.com). It is public, so it is no secret, and without one the
  feature stays hidden.

## Tested with

- A relay and an app of our own in the tests, which also do what no honest one would.
- The last open-source version of WalletConnect's code for apps (2.21.8, Apache-2.0), by hand on 31 December 2026 and
  through the real relay: connecting, signing, a no, another account and network, a wallet that was locked in between,
  45 seconds of silence, and a goodbye.
- [revoke.cash](https://revoke.cash), a real website with a current version of that code, on the same day: it connected
  through the real relay, showed the account of the test, and Kiwi heard when it left.

Both times, the background code of the extension ran in Node. WalletConnect has an ID for such tries, but it does not
work for extensions. So the finished extension has only talked to our own relay so far.

## Cost

- If the protocol changes, somebody has to follow.
- Everything still goes through servers of one company. It could change its terms, or refuse wallets that do not use its
  code.
- Kiwi does not know everything that WalletKit can do: connecting and signing in with a single question, payments,
  messages from apps, and connections without a relay. Apps that offer the first one also ask in the usual way, so they
  work with one question more.
