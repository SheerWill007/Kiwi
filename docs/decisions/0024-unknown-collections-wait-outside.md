# 0024: Unknown collections wait outside the gallery

Status: accepted

## Context

Anybody can send an NFT to any account, and nobody can refuse it. In the accounts that we looked at, most were
advertising or traps. The usual one looks like a voucher and names a website, where a signature gives everything away.
The name and the picture do the work, so a wallet that shows them helps the thief.

## Decision

- **The gallery shows** collections that the marketplace OpenSea has approved or verified, those that the user
  has accepted, and what the user has added by hand.
- **All others wait in a list of their own.** There, a collection is one line: its name without web addresses, how many
  items, and its address. No pictures, no descriptions, and a warning on top.
- **The user has the last word.** They can show any collection and hide any other, and that counts more than what a
  marketplace says.
- **Unknown ones stay marked,** also in the gallery: "Unverified", as for tokens, and still without web addresses in
  their words.
- **If a website brings an NFT,** Kiwi says that it cannot tell whether it is the real one, and shows the address of the
  collection next to its name.

## Cost

- A small honest collection waits outside until the user lets it in.
- The mark of a marketplace is no guarantee, and it can be out of date.
- Taking out web addresses finds the usual ways to write one, and not every trick. That is why the warning is there.
- These choices stay on one device.
