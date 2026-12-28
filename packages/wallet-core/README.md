# wallet-core

The only package that may read a recovery phrase or private key. The extension's service worker is the only
code that uses it. It has not been audited.

It offers wallets, not keys. Every function takes an open wallet, or a vault and a password, and returns what
changed. The package itself remembers nothing.

```ts
const { wallet, words } = await createWallet(password); // show `words` once
// Store `wallet.vault`. Keep `wallet.sessionKey` in memory only, and forget it to lock the wallet.

const next = await renameAccount(wallet, address, 'Savings');
const { raw, hash } = await signTransaction(next, transaction, activeChainId);
const privateKey = await revealPrivateKey(next.vault, password, address); // always needs the password
```

| Functions                                                                                  | What they do                    |
| ------------------------------------------------------------------------------------------ | ------------------------------- |
| `createWallet`, `importPhrase`, `importPrivateKey`, `unlockWallet`, `changeWalletPassword` | Start or open a wallet          |
| `viewWallet`                                                                               | What screens may show           |
| `addAccount`, `addImportedAccount`, `previewKiwi3Accounts`, `addKiwi3Accounts`             | Add accounts                    |
| `renameAccount`, `selectAccount`, `setAutoLock`, `saveSettings`, `confirmBackup`           | Change a wallet                 |
| `revealPhrase`, `revealPrivateKey`                                                         | Show a secret, for the password |
| `signTransaction`, `signMessage`, `signTypedData`                                          | Sign as one account             |
| `syncAddress`, `signForSync`, `sealForSync`, `openFromSync`, `takeOverNames`               | Share names with other devices  |

## Rules

- **Nothing signs a bare hash.** A hash can hide a transaction.
- **Refuse, don't repair.** Anything unknown, missing or inexact is an error.
- **Errors never repeat input.** Library errors are replaced, because some contain the user's words.
- **Wipe secrets after use.** Inside the package, secrets are byte arrays that get overwritten. JavaScript cannot
  promise that no copy is left, and text cannot be overwritten at all.

## Boundary

It has no network access, no storage and no DOM. Lint, TypeScript and a test of the bundled code enforce
that. See [decision 0002](../../docs/decisions/0002-wallet-core-boundary.md). Adding to the approved list is
a security decision: write it down in `docs/decisions/`.

## Tests

`pnpm exec vitest run --project wallet-core`. They use the official vectors, a second implementation
(Foundry), and input made to break things. [test/vectors](test/vectors/README.md) lists the sources.
