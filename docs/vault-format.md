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

All bytes are written in lowercase hexadecimal. Phase 3 decides what the contents look like.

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
