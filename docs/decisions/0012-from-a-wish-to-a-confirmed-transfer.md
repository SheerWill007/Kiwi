# 0012: From a wish to a confirmed transfer

Status: accepted

## Context

Sending is where a mistake costs money. Servers can lie, tokens can cheat, the browser can stop the service worker
at any moment, and nobody can take back what a network has processed.

## Decision

**Preparing**

- The service worker builds the finished transaction, tries it out on the network with `eth_simulateV1`, and keeps
  it in session memory. A transfer that would fail is not prepared. Neither is a token that would not arrive.
- The summary is read back from that transaction, not from what the user typed. The page gets the summary and its
  ID, never the transaction.
- What could be wrong is said in words: a new, look-alike or unused recipient, a contract, a token that Kiwi does
  not know, a fee far above the usual one. The dangerous ones need a tick first.

**Approving**

- To approve, the page names that ID. It works for the last summary shown, for five minutes, and not after a lock or
  on another network.
- The signed transaction is stored in the encrypted wallet **before** it is sent. If anything stops after that,
  Kiwi still knows about it.
- A page that hears no answer asks a second time. The service worker recognises the ID and answers with the same
  transaction. A test in real Chrome stops the service worker at different moments while sending. Each time the
  money has to arrive once, or the page has to say that nothing was sent.

**Following**

- While a transfer is waiting, the screens that show it ask every four seconds what became of it. If the network
  has lost it, Kiwi sends the same transaction again. That can never pay twice, because it is the same one.
- "Faster" and "cancel" make a transaction with the same nonce, the running number of an account, and a fee that is at
  least 12.5% higher. A network takes only one of them.
- The next nonce comes from Kiwi's own list as well, because a server may not know about all that is waiting.

## What a simulation can tell

- It is asked for every transfer. Servers without `eth_simulateV1` get a plain `eth_call`, which only tells whether
  it would fail.
- Only the movement of tokens is counted. The currency of a network always arrives if the transaction works. Networks
  report it differently. With the upgrade called Glamsterdam it looks like a token at `0xff…fe` (EIP-7708), but not if
  somebody pays themselves. In December 2026, Sepolia has that upgrade and Ethereum does not have it yet.
- With that upgrade, the first transfer to an address costs about ten times as much. Kiwi asks for the gas each time
  instead of assuming 21,000. The tests run with the rules from before and after.

## Tests on a real node

`pnpm test:e2e` also starts [Anvil](https://getfoundry.sh), a blockchain on this computer with the real rules. Kiwi
sends there with real signatures, also tokens that keep a part, refuse every transfer or move nothing. The rest of
the tests use a small blockchain in memory, because it can do what a real one cannot: lose a transaction on request.

## Cost

- Contributors need Foundry for `pnpm test:e2e`.
- "Confirmed" means that the transaction is in a block, and Kiwi shows how many came after it. It does not look
  again, so it would not notice if a network took back its latest blocks.
- Transfers are followed only while a page is open and the wallet is unlocked.
- A server can still lie about a simulation. Then the summary is right, but a warning may be missing.
