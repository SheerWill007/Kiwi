# 0019: What the user sees before they say yes

Status: accepted

## Context

A website can write "Claim your reward" on a button that gives everything away. The data of a transaction is made for
machines, and what it is called says little about what it does.

## Decision

**Transactions are tried out**

- Kiwi runs the finished transaction on the network without sending it (`eth_simulateV1`), and compares what the account
  has before and after. The window shows that, and not what the website says: what leaves, what arrives, and who may take
  something later.
- For the comparison, a contract of eight bytes answers how much the account has. It exists only while Kiwi tries
  something out, so this works on every network that knows the method. All 14 built-in servers do.
- Tokens that the user knows are compared by balance. For all others, there are only the events of their contract. A
  dishonest token can invent them, but only about itself, and it is marked as unknown.
- Permissions to take something later are read from what tokens report, and from what Permit2 reports, a contract that
  spends tokens for many apps. If a token reports nothing, Kiwi goes by the transaction itself.
- If nothing changes, and Kiwi cannot read what the transaction is for, it says so. That is no question, only a note.
- What would fail cannot be approved.
- If nobody can try it out, the window shows what the transaction itself says: the money, the token or the NFT that goes
  along. If Kiwi cannot read what the contract is asked to do, or if it is about an NFT, it also says that it does not
  know the rest, and asks for a second confirmation.

**Signatures can be worth as much as transactions**

- Messages are shown as text. Characters that nobody would see are written out, such as `[U+202E]`. What is no text is
  called unreadable, and needs a second confirmation.
- A message that signs in to a website (EIP-4361) has to name the one that is asking. If it names another one, Kiwi warns.
- Typed data is shown field by field. `wallet-core` makes that list, and it signs exactly what is on it. Fields that a
  website sends without describing them are not part of a signature, so they are dropped before anybody sees them.
  [Decision 0006](0006-libraries-for-keys-and-signing.md) had left that open.
- Permits let somebody spend a token without a transaction. Kiwi knows those of tokens (EIP-2612, DAI) and of Permit2, and
  shows them like any other permission.
- Some tokens, such as USDC, can be paid with a signature that somebody else hands in later (EIP-3009). Kiwi shows it as the
  payment that it is: how much, to whom, until when, and who can carry it out. The recipient is checked as in every other
  payment.
- About all other typed data, Kiwi says that it does not know what the website can do with it.

**Warnings**

These need a second confirmation: a permission without a limit, a whole collection, a permission for somebody who is no app,
unreadable data, a transaction that nobody could try out, a sign-in for another website or account, look-alike addresses and
tokens, and an unusual fee. All others are only said. Too many questions teach people to stop reading.

## Tested with

- A real node, where the announced effect has to be the same as the real one, also for a contract that pretends to give
  something.
- [MetaMask's test dApp](https://metamask.github.io/test-dapp/), by hand on 29 December 2026: connecting, all kinds of
  signatures, and transactions with tokens and NFTs. A website with [viem](https://viem.sh) is part of `pnpm test:e2e`.

## Cost

- Kiwi asks the user's server about a transaction before the user has decided. The server learns what they are looking at.
- A contract can notice that it is only being tried out, and behave differently later. A server can lie about the result.
  The window shows the most likely effect, not a promise.
- Some contracts have permissions of their own kind, for example to borrow in somebody's name. Kiwi does not know them.
- Typed data that Kiwi does not know is shown but not explained, such as orders of marketplaces.
- Kiwi has no list of dangerous websites.
