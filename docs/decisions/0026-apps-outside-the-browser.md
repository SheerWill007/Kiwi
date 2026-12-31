# 0026: Apps outside this browser, and why nobody can vouch for them

Status: accepted

## Context

Through [WalletConnect](0025-a-walletconnect-client-of-our-own.md), an app on a phone or in another browser can ask Kiwi
the same as a website. There is one large difference: Chrome says which website is asking, and nobody says which app is.
It says its own name and address. The connection starts with a link that contains the key, so whoever has made the link or
seen it can speak for the app.

## Decision

**The same rules as for websites**

Everything that an app asks goes into the same queue and the same window, through the same code
([0018](0018-what-a-website-may-do.md), [0019](0019-what-the-user-sees-before-a-yes.md)). One account, one question at a
time, a yes for each of them, the same methods, the same refusals, the same warnings. These things differ:

|              | Website                                | App through WalletConnect                                                                    |
| ------------ | -------------------------------------- | -------------------------------------------------------------------------------------------- |
| Who it is    | The browser says so                    | It says so itself, and Kiwi writes "It says that it is …"                                    |
| Networks     | One, and changing it needs a yes       | Several, and each question names one. Another one needs a yes                                |
| How long     | Until the user ends it                 | Until the user ends it, or about a week after the last yes                                   |
| Reading      | Through the user's own servers         | Not at all. Apps have servers of their own                                                   |
| While locked | Sees no account                        | Kiwi is not connected. A question waits for five minutes at the relay, unless it says longer |
| Signing in   | Has to name the website that is asking | Always needs a second confirmation, because the app may only stand in the middle             |

**Links**

- Only the user can bring a link, by pasting it. Kiwi does not open links that begin with `wc:`, because then any website
  could start this.
- A link is good for five minutes and for one question.
- The screen says that a link from somebody else is a trap.

**What WalletConnect's server says about an app**

It can say on which website it has seen the app that sent a message, and whether that website was reported. Kiwi checks
the signature and uses this only for warnings: reported as a fraud, or seen somewhere else than the app says. It never
praises an app for it. The server confirms a website to whoever asks for it in its name, and we tried that with a program
that is no browser.

**What is kept, and when Kiwi is connected**

- Keys, accounts and networks of the connections are part of the encrypted vault, with the name by which the relay knows
  the wallet. That name is made up, says nothing about the accounts, and is thrown away with the last connection.
- Kiwi is connected to the relay only while the wallet is unlocked and there is somebody to listen to. Chrome calls every
  30 seconds then, because it can stop the service worker and nobody else would notice.
- What the user decides is stored first, and the app hears about it afterwards. A message counts as taken only after what
  it changes was stored. If the relay brings one twice, Kiwi recognises that.
- A wallet that was restored from a backup starts without connections. Two wallets with the same keys would answer every
  question.

## Cost

- Somebody who is talked into pasting a link connects with a thief. The window then shows the thief's words. All that Kiwi
  can do is say whose words they are, and show what a transaction would really do.
- The relay learns the IP address, when Kiwi is used, how long the messages are, and which ones belong to the same
  connection. It cannot read or change them, but it can hold them back.
- A question that comes while the wallet is locked for longer than five minutes is lost.
- Kiwi cannot read the QR code of an app. The user has to copy the link.
- Only networks for Ethereum accounts, and nothing that websites cannot ask either.
