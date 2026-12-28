# 0016: How the server finds payments, permissions and prices

Status: accepted

## Context

Nodes answer questions about one block, or search a few blocks for events. Companies sell complete histories, but they
want a key, and they would learn every address of every user. We measured what is free and needs no key in December
2026: SQD's portal was overloaded for six of our seven networks, Blockscout blocks programs, and Etherscan's free
plan leaves out several networks.

## Decision

- **The server has its own indexer**, and asks the same nodes as the wallet. No other company, and no key. Whoever
  runs a server can enter their own nodes.
- **History starts on the day an account connects.** What happened before is not there, and the app says since when the
  list is complete. The same goes for permissions to spend tokens.
- **Tokens:** the indexer reads the events of the tokens on Kiwi's own list, for connected accounts only. Tokens from
  elsewhere do not appear, and neither do transfers of nothing. Scammers use both to put their addresses into a history.
- **The last 90 blocks are read again every time.** A network can still change its mind about them. A payment that is no
  longer there disappears from the list.
- **ETH and other currencies have no events on most networks.** The indexer compares balances instead, a few blocks
  late, and starts from the balance at the moment of connecting. If one has changed, it searches for the block, and
  reads only that one. What no transaction explains was paid by a contract, and the list says so instead of guessing
  which transaction it was. Networks that do have events (EIP-7708) are read like tokens.
- **Gaps are admitted.** If the server was off for so long that the nodes no longer have the blocks, the date in the app
  moves forward.
- **Permissions are checked with the contract** whenever somebody looks at the list, because they can be used up.
- **Prices come from Chainlink**, whose price feeds are contracts on the blockchain. That needs no key either. A price
  that is older than its feed promises is not shown. What has no feed has no price, and neither does test money. The
  interface then says "Price unavailable".

## Taking back a permission

The wallet prepares it like a transfer: it is tried out first, shown once more, and signed after the user approves. It
can only set the permission to zero. Kiwi has no way to give one.

## Cost

- The indexer asks about all connected accounts of a server together. The company behind the node sees them as one
  group. On a server with many users that says little, on a server for one person it says a lot. Such a person can enter
  their own node.
- Incoming payments in ETH show up a few blocks late: three on Ethereum, up to thirty on Polygon.
- Fourteen feeds cover what is on Kiwi's list today. A new token needs a new feed, or has no price.
- Public nodes limit how much they answer. For more than a few users, a server needs nodes of its own.
