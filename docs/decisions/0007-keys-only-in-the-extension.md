# 0007: Keys live only in the extension

Status: accepted

## Context

The web app was going to hold a wallet of its own, in a worker with no network access. But whoever runs a
website can replace that worker too, for everyone or for a single visitor. An extension is a package:
everyone gets the same one, and it changes only with a new release.

## Decision

- Only the extension creates, imports and unlocks wallets. The web app never asks for a phrase, a key or a
  password, and says so.
- The web app connects to the extension like any other site, once Phase 7 makes that possible. It then shows
  balances and history, and asks for signatures in the same approval window as everyone else.
- A lint rule stops the web app from importing `wallet-core`.

## Cost

- Nobody can use Kiwi without the extension, and extensions do not work on phones.
- Until Phase 7, the web app is one page.
- The two apps share buttons, fields and colours, but not their screens. This replaces the shared screens of
  [decision 0001](0001-rebuild-extension-first.md).
