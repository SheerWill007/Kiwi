# 0021: The web app is an ordinary website

Status: accepted

## Context

[Decision 0007](0007-keys-only-in-the-extension.md) says that the web app connects to the extension like any other site,
and shows balances and history. Now it can.

## Decision

- The web app finds Kiwi as in EIP-6963, and asks it like every website does. The extension does not know that it is
  special, and it is not. So the web app also shows that the way for websites is good enough.
- It cannot connect to anything. Its content security policy still says `connect-src 'none'`, and a test of the finished
  file looks for ways out. Balances come through the extension, from the servers that the user has chosen there.
- To send, it fills in the question. The extension tries it out, shows it and asks, as for any other website.
- **It shows no history.** The questions that a wallet answers for websites do not include one, and a special one for
  Kiwi's own site would be a door that others could look for. It lists what was sent from the open page. Everything else is
  in the extension.

## Cost

- This is less than decision 0007 promised.
- The live site still shows Kiwi 3.0. See [the plan](../plan.md#the-live-site).
