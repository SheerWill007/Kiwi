# 0028: Who may take somebody's NFTs

Status: accepted

## Context

To sell an NFT, people allow a marketplace to move everything in a collection, now and later. Most forget that, and it
stays. In September 2026, thieves found a flaw in a contract that Magic Eden had used in 2024, and
[took NFTs and tokens for more than 4 million dollars](https://github.com/RevokeCash/approval-exploit-list/blob/main/exploits/magic-eden.json)
from people who had long stopped using it.

A blockchain only says whether a certain address may move something. It has no list of everybody who may. Such a list can
be made out of all events since the beginning, but free servers refuse to search that far, and
[our own](0016-how-the-server-finds-payments.md) begins on the day of connecting, and only with tokens.

## Decision

- **Kiwi asks the collections themselves,** without any server but a node. For every collection in the gallery it asks
  about a short list of marketplaces, and about everybody whom the user has allowed something with Kiwi. For a single item,
  the contract says who may move it.
- **The list of marketplaces is in `marketplaces.ts`,** with the sources of every address: the code of the marketplace
  itself, or its exchange on the blockchain. The two contracts with the flaw are on it, and marked.
- **Only collections in the gallery count.** Collections that want to be noticed can say anything about permissions too.
- **The screen says what it is based on:** how many collections were asked about which marketplaces, and that others can be
  missing. An error is never shown as "none".
- **Taking back is tried out first,** like everything else. Kiwi does not prepare it if something else would leave the
  account. Neither does it if the permission would still be there afterwards: some collections let a marketplace move
  everything from the start, and the user would pay a fee for nothing.
- **The activity remembers permissions for collections,** with the name of the collection and who has got them.

## Cost

- Somebody whom the user has allowed something with another wallet, and who is not on the list, does not turn up. Services
  that keep all events find more.
- Somebody has to look after the list. A marketplace that is missing is not found, and its name can be out of date.
- It is about the network in use only, like the gallery.
