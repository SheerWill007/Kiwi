# 0018: What a website may do, and who decides

Status: accepted

## Context

Connecting a wallet is where most thefts start. Websites ask for a lot, and people get used to saying yes. The browser can
stop the service worker while a question is still open.

## Decision

This is about websites in the same browser. Apps outside of it follow the same rules, with a few differences that
[0026](0026-apps-outside-the-browser.md) lists.

**What the user allows**

- A website sees **one account**, which the user chooses for it. Showing several would tell the website that they belong
  together. The settings and the popup can change that account at any time.
- A permission is for one exact origin. Another name, another port or no encryption is another website.
- Every website has **its own network**. It starts with the one in use, and changing it needs a yes. The wallet itself and
  all other websites stay where they are.
- While the wallet is locked, a website sees no account, as if it had never been connected.
- The list is part of the encrypted wallet. It says where somebody goes, and that is nobody's business.

**What a website can ask**

| Method                                                            | What happens                                                |
| ----------------------------------------------------------------- | ----------------------------------------------------------- |
| `eth_requestAccounts`, `wallet_requestPermissions`                | The user chooses an account, or says no                     |
| `personal_sign`, `eth_signTypedData_v4`, `eth_sendTransaction`    | The user decides about each one                             |
| `wallet_switchEthereumChain`, `wallet_addEthereumChain`           | The user decides. An added network never replaces another   |
| `eth_accounts`, `eth_chainId`, `net_version`, and permissions     | An answer at once, about this website only                  |
| 23 methods that read a blockchain, such as `eth_call`             | Passed on to the user's own servers, for connected websites |
| `eth_sign`, older typed data, `eth_signTransaction`, all the rest | Refused                                                     |

- Kiwi refuses transactions that hand the account over to a contract (EIP-7702), and any field it does not know.
- It decides about the fee, the number and the network of a transaction itself. A website can ask for more gas, not for
  less.
- Whatever cannot be right is refused before a window opens.

**When a window opens**

- Everything is decided in a window of Kiwi, never in the page. Closing it means no.
- Only a page that the user is looking at, and has used, can open it. All others wait, and Kiwi's icon shows how many. They
  do not get into a window that is open for another website either.
- The button for yes works 0.6 seconds after the same thing has been visible in a window with the focus. Otherwise a
  website could make somebody click where the button is about to appear.
- One question per website at a time. After a no, the user can silence a website for an hour. After the third one, it
  cannot open the window by itself for ten minutes.

**If the browser stops Kiwi**

- Open questions are in Chrome's memory for extensions, never on disk. They are still there when Kiwi starts again.
- A decision is stored before the page hears about it. Kiwi's window closes only when the page has the answer. If it closed
  earlier and the browser stopped Kiwi right then, nobody would be left who starts it again.
- If a page cannot take its answer, Kiwi tries again when it starts, and the page asks when it gets the focus.
- If Kiwi is stopped before its window is there, the page asks again and gets one.
- A transaction is stored before it is sent, as in [decision 0012](0012-from-a-wish-to-a-confirmed-transfer.md). Asked
  again, Kiwi sends the same one. If it was stopped before that, it asks the user again and assumes nothing.
- Tests in real Chrome stop Kiwi at 7 moments after a question and at 15 after a yes. Each time there is a window, the
  website gets one answer, and the network one transaction.

## Cost

- A website that asks for two things at the same time gets an error for the second one.
- Websites cannot add tokens to the wallet (`wallet_watchAsset`) or send several transactions at once
  (`wallet_sendCalls`) yet.
- Kiwi can be used in a private window only if the user allows that in Chrome. A connected website then sees the same
  account there.
- Closing the browser drops open questions, and the pages that asked are gone as well.
