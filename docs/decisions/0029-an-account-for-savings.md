# 0029: An account for savings, with limits that hold back a thief

Status: accepted

## Context

The brief asks for an ERC-4337 account "with an owner and spending limits". It does not say whom the limits bind. They can
be an allowance for other people's keys, or they can protect the owner from a stolen key. The two lead to very different
contracts. We asked, and the answer was: they protect against a stolen key.

A limit is easy to get around if the account can still call anything. Whoever has the key would not send tokens, but give
themselves a permission to take them, sign a payment (EIP-2612, EIP-3009), withdraw from an app to their own address, or
simply choose a very high price for the gas and collect it.

## Decision

- **Only payments within the limits work at once.** Everything else is announced first and waits for three days: larger
  payments, permissions, NFTs, calls to apps, and every change to the account that makes it less safe. The owner can
  cancel it during that time. So a token without a limit is safe by itself, and nobody has to think of everything.
- **A limit works like a bucket.** It can be used up at once, and it fills again evenly within a day. That needs one storage
  slot, and there is no midnight at which it starts from zero.
- **Fees have a limit of their own.** The account counts them while it checks an operation. The rules for bundlers
  ([ERC-7562](https://eips.ethereum.org/EIPS/eip-7562)) forbid a look at the clock there, so what has flowed back counts from
  the next call on. That errs on the safe side. The owner can always call the account directly instead.
- **What makes the account safer works at once:** a lower limit, and a cancelled announcement.
- **No signatures for apps** (ERC-1271). A signature can move tokens, and the account cannot see what it is for.
- **No upgrades and no modules.** Both would be ways around the limits. Whoever wants a newer version creates a new account
  and moves everything there.
- **A new owner has to accept.** A mistyped address cannot lock everybody out.
- **The official EntryPoint 0.9** at `0x433709009B8330FDa32311DF1C2AFA402eD8D009`, from OpenZeppelin's constant. It is on all
  seven networks of Kiwi. Its address is a hash of its code, so the tests use the original, byte for byte.
- **The address of an account depends on its whole setup.** Otherwise somebody could create the account of another person
  with guardians of their own, after money has arrived there.
- **Few storage slots.** Since the upgrade "Glamsterdam", which Sepolia has already, each new one costs about 98,000 gas.
  Creating an account with three limits and three guardians costs about 1.2 million gas there, and about 300,000 under the
  older rules.

## What we did not choose

- **Limits that only count transfers, with free calls to apps.** Everything in the second paragraph above would get around
  them.
- **Counting what leaves in each call.** That protects only the tokens on a list, and not deposits in apps, NFTs or
  permissions that somebody uses later.
- **An allowance for other keys.** Useful, but it does nothing against a stolen key of the owner.

## Tested with

- The official EntryPoint in every test, with the rules that Sepolia has now and with those of the other networks. One test
  reads every single step of the check, and compares it with the rules for bundlers. It found that OpenZeppelin's function
  for copies looks at its own balance, which those rules forbid. So the factory makes the copy itself.
- A copy of Sepolia on our own computer, by hand on 1 January 2027, with [viem](https://viem.sh) and a real bundler
  ([Alto](https://github.com/pimlicolabs/alto) 0.0.21): an account that is created with its first payment, payments, a refusal
  above the limit, an announcement, three days, a recovery by all guardians, and a thief who cannot sign any more.
- With the rules that Sepolia has now, the bundler's own estimate was too low to create an account. It does not count the new
  price of storage yet. With gas limits that we set by hand, everything worked.

The contracts are not on the real Sepolia yet. Its nodes said that they would accept them.

## Cost

- **It is an account for savings.** With apps it is slow, because every call waits for three days. An ordinary account stays
  the better one for them.
- **The waiting time only helps if somebody looks.** Nothing in Kiwi watches such an account yet. A wallet that offers them
  must tell the owner about every announcement.
- A thief still gets the limits, every day, until the guardians have acted. [0030](0030-who-has-the-last-word.md) says how.
- What was paid into the EntryPoint is a deposit for fees, and the limits do not protect it any more.
- The setup is needed again to create an account at an address that already holds money. Whoever loses it before that loses
  the money. So a wallet should create the account together with the first payment into it.
- Nobody has audited it.
