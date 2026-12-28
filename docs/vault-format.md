# Vault format, version 1

A vault is one piece of text. The device stores it, and a backup file contains the same text. This page is
enough to open one without Kiwi, so nobody depends on this project to reach their own keys. A test in
`packages/wallet-core/test/vault.test.ts` follows these steps with Node.js's own cryptography.

```json
{
  "format": "kiwi-vault",
  "version": 1,
  "kdf": {
    "name": "argon2id",
    "memoryKiB": 65536,
    "passes": 3,
    "parallelism": 1,
    "salt": "16 bytes"
  },
  "key": { "iv": "12 bytes", "data": "32-byte data key, then a 16-byte tag" },
  "contents": { "iv": "12 bytes", "data": "the contents, then a 16-byte tag" }
}
```

All bytes are written in lowercase hexadecimal.

## Opening one

1. Put the password in Unicode form NFKC and encode it as UTF-8.
2. Run Argon2id, version 0x13, with the settings and salt from `kdf`. The 32-byte result is the wrapping
   key.
3. Decrypt `key` with the wrapping key and AES-256-GCM. The result is the data key.
4. Decrypt `contents` with the data key and AES-256-GCM.

Steps 3 and 4 also need the additional authenticated data. It is this JSON without spaces, in UTF-8. The
third value is `key` in step 3 and `contents` in step 4:

```json
["kiwi-vault", 1, "key", "argon2id", 65536, 3, 1, "<salt>"]
```

It ties both parts to each other and to every setting. A changed setting, or a part from another vault,
makes decryption fail.

## The contents

The contents are JSON as well, in UTF-8:

```json
{
  "version": 2,
  "entropy": "the bytes behind the recovery phrase, or null",
  "backedUp": true,
  "autoLockMinutes": 15,
  "selected": "0x…",
  "accounts": [
    { "kind": "phrase", "index": 0, "name": "Account 1", "address": "0x…" },
    { "kind": "kiwi3", "number": 2, "name": "Kiwi 3.0 account 2", "address": "0x…" },
    { "kind": "imported", "privateKey": "32 bytes", "name": "Savings", "address": "0x…" }
  ],
  "settings": {
    "networks": {
      "selected": 1,
      "servers": { "1": "https://…" },
      "added": [{ "chainId": 100, "name": "Gnosis", "symbol": "XDAI", "server": "https://…" }]
    },
    "tokens": {
      "1": {
        "added": [{ "address": "0x…", "symbol": "MINE", "name": "My token", "decimals": 18 }],
        "hidden": ["0x…"]
      }
    },
    "activity": [
      {
        "hash": "0x…",
        "chainId": 1,
        "from": "0x…",
        "nonce": 0,
        "kind": "send",
        "recipient": "0x…",
        "token": null,
        "amount": "1500000000000000000",
        "sentAt": 1798459200000,
        "approval": "…",
        "status": "confirmed",
        "block": 26728345,
        "fee": "21000000000000"
      }
    ],
    "services": {
      "server": "https://…",
      "sessions": { "0x…": { "token": "kiwi_…", "expiresAt": 1801051200000 } }
    },
    "sync": {
      "session": { "token": "kiwi_…", "expiresAt": 1801051200000 },
      "version": 3,
      "base": { "account 0": "Account 1" },
      "skipped": [],
      "syncedAt": 1798459200000
    }
  }
}
```

Version 1 had no `settings`. Nobody needs them to get back to their accounts. Each part of them can be missing, and a
part that cannot be read is replaced by the usual one. While a transaction is waiting, its entry in `activity` also
holds the signed transaction, so that it can be sent again. `services` is about the optional server, and `sync` is
`null` unless the user shares names with other devices. A session opens only what the server knows about one account.

BIP-39 turns `entropy` into the words of the recovery phrase, and any other wallet accepts those. The private
key of an account is at `m/44'/60'/0'/0/index` for `phrase` and at `m/44'/60'/number'/0/0` for `kiwi3`.
`wallet-file.test.ts` reads a complete backup this way.

## What Kiwi refuses to read

- Missing or unknown fields, wrong lengths, and text over 4 MB.
- Settings outside these limits, before any work is done. Less would make guessing easier, and more could
  freeze the browser.

| Setting       | From  | To     |
| ------------- | ----- | ------ |
| `memoryKiB`   | 65536 | 262144 |
| `passes`      | 3     | 10     |
| `parallelism` | 1     | 4      |

## What this does not protect

- **A weak password.** Argon2id makes each guess slow, but it cannot rescue a password that is easy to guess.
- **Old copies.** A backup opens with the password it was made with, even after that password was changed.
- **Going back in time.** Someone who can write to the device can put back an older vault. Kiwi cannot tell.
- **Size.** The length shows roughly how much the vault holds.
