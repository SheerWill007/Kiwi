# 0011: Settings live in the encrypted wallet

Status: accepted

## Context

The address of a user's own server often contains a personal key. Which networks somebody added, and later which
sites they connected to, also says something about them.

## Decision

- Everything the user sets is part of the encrypted vault. It is in every backup, and nobody without the password
  can read or change it.
- `wallet-core` stores these settings and does not look inside. `blockchain-sdk` owns the part about networks, and
  checks it again whenever it is read.
- The contents of the vault are now version 2. Version 1, which had no settings, still opens.
- Settings that cannot be read are replaced by the usual ones. A problem with a network must never keep anybody
  from their accounts.
- If an update of Kiwi adds a network that a user had added, their server stays in use for it.

## Cost

- An older Kiwi cannot open a wallet that a newer one has saved. It says that it needs an update.
- Every change of a setting encrypts the whole vault again. That takes milliseconds.
