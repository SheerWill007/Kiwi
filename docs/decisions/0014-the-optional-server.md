# 0014: What the optional server does, and what it may know

Status: accepted

## Context

Prices, incoming payments and permissions to spend tokens cannot be read from a node in a few questions. They need a
server that keeps watching. Such a server learns who asks, and whoever runs it could sell that or lose it.

## Decision

- **Kiwi works without it.** Nothing is asked until somebody enters the address of a server in the settings. Creating
  accounts, signing and sending never use it, and no answer from it can change what gets signed. A test switches the
  server off in the middle and goes on sending.
- **There is no public server of Kiwi yet.** People run their own, or use one of somebody they trust. Running one for
  everybody is part of Phase 12.
- **Every account connects by itself.** The user decides that for each one. The server stores no link between accounts.
- **Signing in is a signature, as in EIP-4361.** The server only hands out a code that works once, for five minutes.
  The wallet writes the text around it, and that text names the server the user has typed. So a server cannot make
  the wallet sign something else, and a signature for one server is worthless for all others. Both sides are tested
  with the same file, `backend/rust-api/tests/sign-in.txt`.
- **A session lasts 30 days.** The server stores only its SHA-256 hash, and the wallet keeps it in the encrypted
  vault. A session that has run out is renewed without a question. One that was ended early stays ended, because
  somebody wanted that, for example on another device.
- **No request contains the address of an account**, except the one that signs in. Everything else is about the
  account of the session, so nobody can ask about somebody else.
- **Leaving deletes everything**, at once. Whoever does not come back for 90 days is deleted as well.
- **News come through a WebSocket** that says only that there is something new. The wallet then asks for it as
  always. There is one connection, for the account in use, and it ends when the wallet locks.
- **Messages of the browser are generic.** They show on a screen that others can see, so there is no amount, name or
  address in them. Chrome asks for the permission when the user turns them on, and not before.

## What the server cannot do

| It could try to                    | What happens                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Make the wallet sign a transaction | Nothing from it is ever signed, except for the code in the text above                                   |
| Call a fake token verified         | The wallet uses its own list, and shows the name from that list                                         |
| Invent a payment                   | It shows up in the history, but not in the balance, which comes from the nodes that the user has chosen |
| Show a wrong price                 | The amount next to it is still right, and the amount is what gets signed                                |
| Link accounts by IP address        | Possible while it runs. Kiwi's own code logs no addresses, and forgets an IP address after a minute     |

## Cost

- A user without a server sees no prices and no incoming payments, only the balance.
- News and messages come only while the wallet is unlocked. Listening while it is locked would mean a session outside
  the vault.
- On several devices, deleting an account from the server ends it on all of them.
- Accounts that connect within the same minute probably belong to the same person. The times in the database show that.
