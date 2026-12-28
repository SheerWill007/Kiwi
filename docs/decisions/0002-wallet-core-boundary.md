# 0002: How the wallet-core boundary is enforced

Status: accepted

## Context

`wallet-core` handles keys and must never reach the network. A list of forbidden things always misses
one, such as `navigator.sendBeacon`, a new browser API, or a package that makes requests on its own.

## Decision

Allow a short list and refuse everything else, in three layers.

1. **Imports.** A lint rule accepts only the package's own files and the names in
   `WALLET_CORE_IMPORTS`. It covers static, dynamic, type-only and re-exported imports, relative paths
   that leave the package, and names built at run time.
2. **Globals.** Only JavaScript's own built-ins exist. Any other global is an error, so new browser APIs
   are refused without anyone listing them. Declaring a global, `eval` and `new Function` are errors
   too.
3. **Types.** The package compiles without DOM, browser or Node types, so `fetch` does not compile.

The layers do not depend on each other. The lint rule has its own list of built-ins, so adding browser
types to the package's `tsconfig.json` does not make it accept them.

Comments inside the package cannot switch the lint rules off. `blockchain-sdk` has an import list of its
own, which keeps `wallet-core` and key libraries out of it.

`scripts/eslint/boundaries.test.ts` runs the project's real lint configuration against code that tries
to break each rule.

## Cost

- Adding a library to `wallet-core` needs a change to the list and a decision record. That is the point.
- WebCrypto and `TextEncoder` are not on the list yet. Phase 2 adds what it needs.
- Lint is not a sandbox. It stops mistakes and makes a deliberate bypass easy to see in review, but it
  does not look inside approved packages. Phase 2 also checks the bundled code, dependencies included,
  for network calls.
