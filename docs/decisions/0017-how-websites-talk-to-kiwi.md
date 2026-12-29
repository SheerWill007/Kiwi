# 0017: How websites talk to Kiwi

Status: accepted

## Context

Websites expect a wallet inside the page, as an object that they can ask. Whatever is inside a page belongs to that
page: it can read it, change it and pretend. And a wallet that is on every page can also harm every page.

## Decision

**Two small scripts in every page**

- `provider.js` runs in the world of the page. It offers what [EIP-1193](https://eips.ethereum.org/EIPS/eip-1193)
  describes, and introduces itself as in [EIP-6963](https://eips.ethereum.org/EIPS/eip-6963), so that people with
  several wallets can choose. Nothing in it protects anybody.
- `relay.js` runs beside the page, in a world that the page cannot reach. It only passes messages on. Both together
  have less than 5 kB, import nothing, and wake Kiwi only when the page asks something.
- `window.ethereum` belongs to whoever was there first. Kiwi takes the place only if it is free, and never claims to be
  another wallet.

**A line of their own**

- When the page starts, the first script hands the second one a `MessagePort`. The usual way, `window.postMessage`,
  would let every other script in the page listen, and let a frame inside the page speak for it.
- A test in real Chrome tries both: a script that listens from the very beginning, and a frame.

**Who is asking**

- Chrome says which website a message comes from. Kiwi never looks at what the page says about that.
- Every document has an ID in Chrome. Answers go to that document, so they cannot reach another website that has been
  opened in the same tab.

**Where**

- On all websites with HTTPS, and on this computer. The user decided that, because otherwise every website would have to
  be switched on by hand. Without encryption, anybody on the way could change what a website asks for.
- Only in the page itself, not in frames inside it. A frame can come from anybody, and the address bar does not name it.

**Messages, not an open connection**

- An open connection would keep the service worker running as long as any website is open, and break whenever Chrome
  stops it. So the relay sends one message per request, and Kiwi sends one back when somebody has decided.
- The relay gives every request an ID and asks again if it hears nothing. Kiwi recognises the ID.

## What a website learns without permission

That Kiwi is installed, like with every wallet of this kind. It sees no account, and always the same network. It does not
hear when the user does something in the wallet: the relay passes on only what has changed for this page.

## Cost

- Chrome says "Read and change all your data on all websites" when Kiwi is installed. That is what a script on every page
  could do. A test limits both scripts to the few functions that they need, and nothing else runs in pages.
- Wallets inside frames do not work, for example in Safe Apps.
- Somebody who has taken over the browser's process for a page can send whatever that page could send.
