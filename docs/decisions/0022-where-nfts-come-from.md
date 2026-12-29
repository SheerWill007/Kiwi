# 0022: Where NFTs come from, and who says whose they are

Status: accepted

## Context

A blockchain can say whose an NFT is, but not what an account owns. Free nodes search for events only if they are told
the contract, and some refuse altogether. So somebody has to keep an index of all collections. That is a business of its
own, and a shaky one: [SimpleHash](https://www.alchemy.com/blog/migrating-nft-data-from-simplehash-to-alchemy) and
[Reservoir](https://crypto.news/reservoir-infra-provider-for-coinbase-and-metamask-shuts-down-nft-services/) closed in 2025. The services that are left need a key, and a key inside an extension belongs to everybody.

## Decision

- **The optional server asks
  [Alchemy](https://www.alchemy.com/docs/reference/nft-api-endpoints/nft-api-endpoints/nft-ownership-endpoints/get-nf-ts-for-owner-v-3),**
  with a key of whoever runs the server (`KIWI_ALCHEMY_KEY`). It has all seven networks. Without a key, the server says
  that it does not look for NFTs, and the wallet says so too. Everything about this company is in one file,
  `nft_provider.rs`.
- **Whose an NFT is, only the blockchain says.** The wallet asks the user's own nodes before anything gets into the
  gallery, again when somebody opens an item, and once more before it is sent. What a contract does not confirm is not
  shown. So a wrong or dishonest list can leave something out, but it cannot put anything into the gallery.
- **Without a server, people add NFTs by hand,** by the address of the collection and the number. Some collections can
  list what somebody owns, and then the address is enough.
- **Words are text.** Names, descriptions and properties come from the company, or from the contract if it holds them
  itself. The server and the wallet both cut them to a sensible length and remove characters that nobody would see. If a
  contract only names a web address, Kiwi does not open it: whoever runs that website would learn who looks at the item.
- **Sending works like everything else,** as in [0012](0012-from-a-wish-to-a-confirmed-transfer.md). The transfer is
  tried out first. If anything else would leave the account, if somebody would get a permission, or if the item would
  not leave, Kiwi does not prepare it. If nobody can try it out, that needs a second confirmation. If a collection makes
  the transfer take far more work than usual, Kiwi says so, because the user would pay for that. The same goes for
  tokens.

## What the company learns

The addresses of the accounts that are connected to that server, when somebody looks at the gallery. It sees the server
and not the user, so it learns no IP address. The screen for connecting says that the address may be passed on.

## Numbers from December 2026

- A question about 100 NFTs costs
  [480 units](https://www.alchemy.com/docs/reference/compute-unit-costs), and the
  [free plan](https://www.alchemy.com/pricing) has 30 million a month. That is about 62,000 questions.
- The server keeps an answer for two minutes. One client can cause 30 questions a minute.
- If a page of 100 has nothing for the gallery, the wallet goes on by itself, up to five pages.

## Cost

- Without a server and its key, nothing is found automatically.
- If the company closes, somebody has to write another `nft_provider.rs`.
- Contracts that do not follow ERC-721 or ERC-1155 are not supported, such as CryptoPunks and CryptoKitties.
- What was added by hand stays on that device.
