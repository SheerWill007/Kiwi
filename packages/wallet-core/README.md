# wallet-core

The only package that may read a recovery phrase or private key. No app uses it yet; Phase 3 connects it to
the first screens. It has not been audited.

| Export                                                                    | What it does                                                 |
| ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `RecoveryPhrase`                                                          | Creates and reads BIP-39 phrases, gives a signer per account |
| `parsePrivateKey`                                                         | Reads a private key the user typed                           |
| `Signer`                                                                  | Holds one key. Signs transactions, messages and typed data   |
| `createVault`, `unlockVault`, `readVault`, `writeVault`, `changePassword` | The encrypted vault                                          |
| `WalletError`                                                             | Every expected failure, with a `code`                        |

```ts
const phrase = RecoveryPhrase.create();
const entropy = phrase.entropy();
const { vault, dataKey } = await createVault(password, entropy);
entropy.fill(0); // store `vault`, and keep `dataKey` in memory only

const signer = phrase.signer(0);
const { raw, hash } = signer.signTransaction(transaction, activeChainId);
```

## Rules

- **Nothing signs a bare hash.** A hash can hide a transaction.
- **Refuse, don't repair.** Anything unknown, missing or inexact is an error.
- **Errors never repeat input.** Library errors are replaced, because some contain the user's words.
- **Wipe secrets after use.** Call `wipe()` on phrases and signers, and overwrite byte arrays you were given.
  JavaScript cannot promise that no copy is left, and text cannot be overwritten at all.

## Boundary

It has no network access, no storage and no DOM. Lint, TypeScript and a test of the bundled code enforce
that. See [decision 0002](../../docs/decisions/0002-wallet-core-boundary.md). Adding to the approved list is
a security decision: write it down in `docs/decisions/`.

## Tests

`pnpm exec vitest run --project wallet-core`. They use the official vectors, a second implementation
(Foundry), and input made to break things. [test/vectors](test/vectors/README.md) lists the sources.
