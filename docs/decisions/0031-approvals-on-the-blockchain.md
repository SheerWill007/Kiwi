# 0031: Approvals on the blockchain, and a list of tokens that waits a day

Status: accepted

## Context

The brief asks for "multi-signature approval" and for a "verified token list". There are two usual ways to approve something
together. Members can send transactions to the contract, or they sign a text and somebody collects the signatures. The second
way costs the members nothing. But the signatures have to get from one to the other, which most wallets do through a server,
and a member has to understand what they sign.

A list of tokens is only as good as the keys of those who write it.

## Decision

### Multisig

- **Every approval is a transaction.** No server is needed, and everybody can see who has approved what. This fits a wallet
  that has to work without Kiwi's server.
- **A member approves exact calls.** The number of a proposal is a hash of the calls, the contract and the network. If the
  order of transactions changes, an approval cannot end up with a different proposal.
- **A change of members ends all open proposals.** So the approval of somebody who has left, or whose key was stolen, never
  counts later.
- **Proposals end after 30 days,** and each one can be executed once.
- **An approval is one bit,** and not a new storage slot. That makes it cheap, also after the upgrade "Glamsterdam".
- **It is an ordinary contract** and no ERC-4337 account. It can own a [smart account](0029-an-account-for-savings.md), be a
  guardian, or look after the list of tokens.

### List of tokens

- **Curators add and remove tokens, an admin chooses the curators.** The best admin is a multisig. Handing over the
  administration takes three days. These rules come from OpenZeppelin.
- **A new token counts after a day,** and removing works at once. If somebody steals the key of a curator, there is time to
  remove what they have added before a wallet believes it.
- **It holds addresses only.** Names and symbols come from the token itself, and anybody can choose them.
- **Kiwi does not use it yet.** Whether a token is verified is still decided in the wallet, from the list that comes with it.

## Cost

- An approval costs the fee of a transaction.
- Creating a multisig costs about 1.5 million gas, and about 10 million after the upgrade, because every one brings its own
  code.
- "Verified" means that a curator has looked at the address. Nothing more.
