# 0015: Names and settings on several devices

Status: accepted

## Context

The recovery phrase brings back accounts on another device, but not their names, added networks or tokens. The brief
allows an optional exchange of these through the server. The server must not be able to read them.

## Decision

- **Off until the user turns it on**, on every device.
- **What is exchanged:** the names of accounts that come from the phrase, the numbers of old Kiwi 3.0 accounts in use,
  networks that the user added, and which tokens they added or hid. **Never:** a key, the phrase, the password, an
  address of an account, an imported account, or the user's own servers. A network whose server address has anything
  after the host stays on its device as well, because that is often a personal key.
  What each device is connected with is exchanged as well, in lists of their own
  ([0027](0027-connections-on-other-devices.md)).
- **The wallet encrypts it first.** Three keys come from the bytes behind the phrase with HKDF-SHA256, through WebCrypto:

  | Purpose              | `info` of HKDF                   | Used for                               |
  | -------------------- | -------------------------------- | -------------------------------------- |
  | Who is asking        | `kiwi-wallet/sync/identity/1`    | Signing in, with an address of its own |
  | What is exchanged    | `kiwi-wallet/sync/contents/1`    | AES-256-GCM, with a new random IV      |
  | Lists of the devices | `kiwi-wallet/sync/connections/1` | The same                               |

  Accounts are derived in another way (BIP-32), so none of these can ever be the key of an account. Nothing has to be
  typed on the second device, because both have the phrase already.

- **The address that signs in is no account.** It holds no money and appears on no blockchain. The server is not told
  that it belongs to the accounts that are connected.
- **Two devices can change different things at the same time.** Every name, network and token is an entry of its own.
  Each device remembers what all of them last had in common, and takes over what others have changed since. If two
  devices changed the same entry, the later one wins. Accounts are only ever added.
- **Every version has a number**, and the number is part of the encryption. The server cannot pass an old version off
  as a new one. If it returns an older one than before, nothing that a device knows gets lost.
- **Deleting it deletes it for all devices.** The others notice, and stop by themselves instead of bringing it back.

## Format

The contents are `iv` (12 bytes) followed by the encrypted text and its tag (16 bytes), in hexadecimal. The additional
data is `["kiwi-sync",1,<version>]` in UTF-8. The text is JSON:

```json
{
  "format": 1,
  "items": {
    "account 0": "Savings",
    "kiwi3 7": "Old savings",
    "network 100": { "name": "Gnosis", "symbol": "XDAI", "server": "https://rpc.example/" },
    "token 1 0x…": { "symbol": "MINE", "name": "My token", "decimals": 18 },
    "hidden 1 0x…": true
  }
}
```

A device keeps entries that it does not understand, so that an older Kiwi does not delete what a newer one has added.

## Cost

- Whoever has the recovery phrase can read this as well. They have the money too, so that changes little.
- The address for sync and an account sign in from the same place, often within the same minute. A server that pays
  attention to that can guess that they belong together.
- The length shows roughly how much there is, and every change shows when a device was used.
- A wallet that was made from a private key has no phrase, so it cannot take part.
