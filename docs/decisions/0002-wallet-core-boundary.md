# 0002: How the wallet-core boundary is enforced

Status: accepted

## Context

`wallet-core` handles keys and must never reach the network. A list of forbidden things always misses
one, such as `navigator.sendBeacon`, a new browser API, or a package that makes requests on its own.

## Decision

Allow a short list and refuse everything else, in four layers.

1. **Imports.** A lint rule accepts only the package's own files and the names in
   `WALLET_CORE_IMPORTS`. The list names each function, not just each package. The rule covers static,
   dynamic, type-only and re-exported imports, relative paths that leave the package, and names built at
   run time.
2. **Globals.** Besides JavaScript's own built-ins, only `crypto`, `TextEncoder` and `TextDecoder` exist. Any
   other global is an error, so new browser APIs are refused without anyone listing them. Declaring a global,
   `eval` and `new Function` are errors too.
3. **Types.** The package compiles without DOM, browser or Node types, so `fetch` does not compile.
   `src/platform.d.ts` declares the three globals above, and only the parts that are used.
4. **Bundle.** A test builds the package with every dependency inside and lists all it can reach. The list
   must be exactly `crypto`, `TextEncoder` and `TextDecoder`. This is the only layer that sees inside
   dependencies.

The layers do not depend on each other. The lint rule has its own list of built-ins, so adding browser
types to the package's `tsconfig.json` does not make it accept them.

Comments inside the package cannot switch the lint rules off. `blockchain-sdk` has an import list of its
own, which keeps `wallet-core` and key libraries out of it.

The other direction is checked too. Only the extension's service worker may import `wallet-core`: lint refuses it
in the web app and in the extension's pages, and a test of the built files looks for its code in those pages.

`scripts/eslint/boundaries.test.ts` runs the project's real lint configuration against code that tries
to break each rule.

## Cost

- Adding a library to `wallet-core` needs a change to the list and a decision record. That is the point.
- These checks are not a sandbox. They stop mistakes and make a deliberate bypass easy to see in review. Code
  that hides on purpose could still get past them.
