# 0001: Rebuild as a monorepo, extension first

Status: accepted. [Decision 0007](0007-keys-only-in-the-extension.md) replaces the part about shared screens.

## Context

Kiwi 3.0 was a prototype web app for Ethereum and Solana. It kept keys in page state, had no encrypted
storage, and used Ethers.js. A web app also depends on its server: whoever controls the server can
change the code and take keys.

## Decision

- Start a new codebase for Ethereum-compatible networks only. Nothing is carried over from Kiwi 3.0
  except the name, the mark and the lime accent.
- The browser extension is the main product. The web app is second.
- Both apps share their screens through `packages/ui`. The extension has a popup from Phase 1, so
  wallet features reach it from Phase 3. Phase 7 adds what dApps need.
- MetaMask is a reference for what a wallet should do, nothing more. Its licence restricts commercial
  use, so none of its code, text, assets or design is copied, and its source stays out of this
  repository.

## Cost

- Solana support ends with Kiwi 3.0.
- Shared screens cannot use a browser API that only one of the two apps has.
- Kiwi 3.0 accounts use a non-standard derivation path. See [the plan](../plan.md#accounts-made-by-kiwi-30).
