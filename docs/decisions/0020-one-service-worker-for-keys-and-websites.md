# 0020: Keys and websites share one service worker

Status: accepted

## Context

The service worker opens the vault, talks to servers and, from Phase 7 on, answers websites. If one of these parts had a
hole, the others would be next to it. The [threat model](../threat-model.md) asked whether signing should move to a place
of its own.

## What was considered

| Where signing could happen                          | What it would change                                                                                                                 |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| A hidden page of the extension (offscreen document) | Nothing. It has the same rights and the same storage. Code that has taken over the service worker could open it and ask it           |
| A sandboxed frame inside such a page                | It could not reach Chrome's storage or a server. But the service worker would still have to give it the key, so it still has the key |
| Another extension                                   | A real border, and everybody would have to install two                                                                               |
| Another program on the computer                     | A real border as well, with an installer for every system. Hardware wallets do this better, and could be added without all of this   |

The key has to come out of Chrome's memory for extensions, and everything that runs in the service worker can read that
memory. As long as this is so, moving the signature moves nothing that matters.

## Decision

Signing stays in the service worker. What protects it is that only our own code runs there:

- No code comes from outside, and Chrome enforces that. `wallet-core` may use only named functions of approved packages,
  and tests list everything that the finished files can reach.
- Messages of websites arrive through one function that accepts them only in one exact form. No name that a website sends
  is ever used to find a function.
- Messages of apps outside the browser ([0026](0026-apps-outside-the-browser.md)) are opened and read by a package that has
  no key of an account, and then go the same way as those of websites.
- What comes from websites and apps is data for the wallet. It becomes text on a screen, or something that `wallet-core` checks
  field by field.
- Keys are opened for one signature and overwritten afterwards, as far as JavaScript can do that.

## Cost

A dependency with bad intentions that gets into the service worker could take an unlocked key. The rules for dependencies in
[decision 0003](0003-dependency-policy.md) are what stands against that. The review in Phase 12 looks at this again.
