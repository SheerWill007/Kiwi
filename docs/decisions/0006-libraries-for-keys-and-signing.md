# 0006: Libraries for keys and signing

Status: accepted

## Context

`wallet-core` needs recovery phrases, key derivation, signatures, password hashing, and the exact encodings
Ethereum signs. None of that should be written by hand. Every library here runs next to private keys, so each
one also adds risk.

## Decision

| Job                                       | Library                          | Sees secrets |
| ----------------------------------------- | -------------------------------- | ------------ |
| Recovery phrases, key derivation          | `@scure/bip39`, `@scure/bip32`   | Yes          |
| Signatures, Keccak-256, Argon2id          | `@noble/curves`, `@noble/hashes` | Yes          |
| AES-256-GCM and random numbers            | WebCrypto, part of the browser   | Yes          |
| Encoding of transactions, messages, types | `viem`                           | No           |

- **viem never gets a key.** It turns public data into bytes, and noble signs their hash. viem could sign too,
  but it takes keys as text, which cannot be overwritten. It also uses `@noble/curves` 1.9.1, from before
  version 2.3 hardened signing against timing attacks.
- **Our own checks come first.** viem accepts input that a wallet should not sign: fields that the types do not
  mention, numbers JavaScript has already rounded, and transactions that turn into another type because of an
  extra field. `transaction.ts` and `typed-data.ts` refuse all of that before viem sees it.
- **Only named functions.** viem also contains network code. The import list in `scripts/eslint/boundaries.js`
  names each function `wallet-core` may use, and a test checks the bundled result.

## How far these libraries have been checked

- `@noble/curves`: full audit by Trail of Bits at version 2.3, in August 2026.
- `@noble/hashes`: audited by Cure53 at version 1.0, in January 2022. **Its Argon2id came later and has had no
  independent audit.** Our tests compare it with RFC 9106, the reference implementation and OpenSSL.
- `wallet-core` itself has not been audited.

## Cost

- noble and scure stay at 2.5.0. See [decision 0003](0003-dependency-policy.md).
- The bundle contains Keccak-256 twice, because viem brings its own copy.
- Strict typed data may refuse a dApp that sends extra fields, which other wallets ignore. Phase 7 decides
  whether to drop such fields instead, once a screen shows exactly what is signed.
  ([Decision 0019](0019-what-the-user-sees-before-a-yes.md): they are dropped before the user sees the rest.)
