# 0010: Which servers Kiwi asks, and what they see

Status: accepted

## Context

A wallet has to ask somebody what is on a blockchain. Whoever runs that server sees the IP address of the user
and the accounts they ask about, and can answer anything. Nobody gives free servers to a wallet without limits,
and a key inside an extension is public.

## Decision

| Network         | First                                 | If it fails                 |
| --------------- | ------------------------------------- | --------------------------- |
| Ethereum        | `ethereum-rpc.publicnode.com`         | `eth.drpc.org`              |
| Polygon         | `polygon-bor-rpc.publicnode.com`      | `polygon.drpc.org`          |
| BNB Smart Chain | `bsc-rpc.publicnode.com`              | `bsc-dataseed.bnbchain.org` |
| Arbitrum One    | `arbitrum-one-rpc.publicnode.com`     | `arb1.arbitrum.io`          |
| Optimism        | `optimism-rpc.publicnode.com`         | `mainnet.optimism.io`       |
| Base            | `base-rpc.publicnode.com`             | `mainnet.base.org`          |
| Sepolia         | `ethereum-sepolia-rpc.publicnode.com` | `sepolia.drpc.org`          |

- **PublicNode is first everywhere**, so that usually one company sees the accounts, not seven. Its terms allow
  use without a key, also in production. Its [privacy policy](https://www.publicnode.com/privacy) says that it
  keeps IP addresses for at most 24 hours and does not link them to wallets. We cannot check that.
- **The second server has another operator** and is asked only when the first one fails. Several of them say that
  they are not meant for production, which is why they are not first.
- **The user's own server is used alone.** Falling back to ours would show the accounts to somebody the user did
  not choose.
- **Every server has to say its chain ID first.** Kiwi asks again after a minute, and does not use a server on
  another network.
- **An answer that cannot be right counts as no answer**, and the next server is asked. The same goes for answers
  over 2 MB and for redirects to another address.
- **Nothing is asked while the wallet is locked.**
- The page of a network asks all of its servers how they are doing. That shows them the IP address of the user,
  but no account.

`pnpm test:servers` asks all of them and calculates a fee with each. CI does not run it, because servers of other
people should not decide whether our code passes.

## Our own client instead of viem's

viem can open connections too. We use only its encoding, and wrote the part around `fetch` ourselves. A wrong
chain ID or a nonsense answer then leads to the next server, no dependency with network code runs next to the
keys, and one file is the only way out. Lint and a test of the built service worker check that.

## No new permission

Chrome allows these requests as long as the server accepts requests from browsers, and all of ours do. A user's
own node has to accept them too. The alternative, access to all websites, would be far more than a wallet needs.

## Cost

- Public servers have limits, change and disappear. An update of the extension is then the only fix for users who
  did not choose their own.
- Both servers can lie. Kiwi does not compare their answers, because then both would always see the accounts.
- The extension can now connect to any address with HTTPS, because users can enter one. Its pages cannot: their
  own policy keeps them offline, and only the service worker connects.
