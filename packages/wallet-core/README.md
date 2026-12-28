# wallet-core

The only package that may read a recovery phrase or private key. Nothing is built here yet; Phase 2
adds it.

It has no network access, no storage and no DOM. Three things enforce that:

1. **Lint:** imports must be on the approved list in `scripts/eslint/boundaries.js`, and only
   JavaScript's own built-ins exist as globals. Comments cannot switch this off.
2. **TypeScript:** no DOM, browser or Node types, so `fetch` does not compile.
3. **Tests:** `scripts/eslint/boundaries.test.ts` tries to break each rule.

Adding to the approved list is a security decision. Write it down in `docs/decisions/`.
