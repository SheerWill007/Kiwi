# Security model

What Kiwi protects, where secrets live, and what it cannot protect. This describes the target design.
[plan.md](plan.md) says which parts exist today. Kiwi has not been audited, and passing tests do not
make it secure.

## What we protect

1. Recovery phrases and private keys.
2. The user's decision: only what they approved gets signed.
3. The user's privacy: which addresses belong together, and to whom.

## Where each secret lives

| Secret                       | On disk                    | In memory                                                                                       | Removed                              |
| ---------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------ |
| Recovery phrase, private key | Only inside the vault      | Inside `wallet-core`, while signing or exporting. In the page, while the user types or reads it | Right after use, as far as possible  |
| Password                     | Never                      | While Argon2id runs                                                                             | Right after                          |
| Wrapping key (from Argon2id) | Never                      | While it unwraps the data key                                                                   | Right after                          |
| Data key                     | Only wrapped, in the vault | Service worker and `storage.session`, while unlocked                                            | Lock, auto-lock, browser close       |
| Session with the server      | Only inside the vault      | Service worker, while it asks. The server stores a hash                                         | Disconnecting, or after 30 days      |
| Key of a connected app       | Only inside the vault      | Service worker, while unlocked. The app has the same key                                        | Disconnecting, or after a quiet week |

JavaScript cannot guarantee that memory is erased. Strings cannot be overwritten, and the engine may
have made copies. `wallet-core` keeps secrets in byte arrays where it can and overwrites them after
use. That shortens the exposure, but it does not end it.

## Vault

[vault-format.md](vault-format.md) describes the file exactly.

- Password to wrapping key: Argon2id, 64 MiB, 3 passes, parallelism 1, with a random salt.
- The wrapping key unlocks a random 256-bit data key. The data key encrypts the vault.
- Both steps use AES-256-GCM through WebCrypto, with a fresh random IV each time.
- The version and Argon2id settings are stored with the vault, so they can be raised later. They are
  authenticated, and settings outside safe limits are refused before any work is done.
- Changing the password also makes a new data key. An old copy of the vault and the old password
  cannot open the new one. They still open the old one, and a copy of that can stay in Chrome's files for a while.
  Someone who knows the old password is a reason to make a new wallet.
- A new password needs at least 12 characters.

## Who can do what

| Party                   | Can                                                                                          | Cannot                                            |
| ----------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Web page                | Ask for anything, and see that Kiwi is installed                                             | See accounts before approval, or fake its origin  |
| App outside the browser | Ask for the same as a web page, and claim to be anybody                                      | See accounts before approval, or prove who it is  |
| Relay of WalletConnect  | See the IP address, when Kiwi is used and which messages belong together, and hold them back | Read, change or invent a message                  |
| RPC node                | Lie about balances and fees, refuse service, log IP addresses, accounts and recipients       | Alter an approved transaction, or get a signature |
| Optional server         | Show wrong prices, history or pictures, see which accounts connected and from where          | Receive a secret, sign, or stop the user sending  |
| Web app host            | Show wrong information, and ask for signatures like any site                                 | Get a key, because the web app has none           |
| Extension release       | Replace the extension's code                                                                 | Nothing limits this one. See the threat model     |
| Malware on the device   | Read anything while the wallet is unlocked                                                   | Open a locked vault that has a strong password    |

## Rules

**Secrets**

- Secrets never reach the backend, web pages, logs, analytics or error reports. Kiwi ships no analytics.
- Encrypted backups are files the user keeps. Kiwi never uploads them.
- Showing or exporting a secret always asks for the password again. A private key hides itself after a minute,
  and a phrase is forgotten when the user leaves the screen.
- Fields that take a secret keep it from spell check, which can send it to Google, and from the files Chrome
  uses to restore pages.
- Error messages never repeat what the user typed, and objects that hold a key cannot be printed or saved.

**Signing**

- Nothing in `wallet-core` signs a bare hash. It signs messages, typed data and transactions, each marked as
  what it is.
- A transaction or typed data with anything unknown, missing or inexact is refused.
- The active network and the sender are checked again right before signing.

**Sending**

- Every transfer is tried out on the network first. One that would fail is not prepared, and neither is a token that
  would not arrive.
- The summary is read back from the finished transaction, and exactly that one gets signed. It can be approved once,
  within five minutes, and not after a lock.
- A signed transaction is stored before it is sent. A crash at any moment cannot make anybody pay twice. See
  [decision 0012](decisions/0012-from-a-wish-to-a-confirmed-transfer.md).
- Kiwi warns about new, look-alike and unused recipients, contracts, unknown and imitated tokens, unusual fees, and
  contracts that turn a transfer into a lot of work at the user's expense. The dangerous ones need a second
  confirmation.
- Amounts are never rounded, neither when they are read nor when they are sent. A list shows fewer digits, and never
  more than there is.

**Code**

- `wallet-core` has no network access, and `blockchain-sdk` has no keys. Lint, TypeScript and tests
  enforce both.
- Raw HTML is never rendered. Lint blocks the APIs that do it.
- No remote code, no `eval` and no WebAssembly. The content security policy blocks all three. See
  [decision 0004](decisions/0004-argon2id-without-webassembly.md).

**NFTs**

- Whose an NFT is, only the blockchain says, and Kiwi asks the user's own nodes before it shows one. See
  [decision 0022](decisions/0022-where-nfts-come-from.md).
- Names, descriptions and properties are text and nothing else. A web address in them is never opened, neither by the
  wallet nor by the server.
- Nobody loads anything from whoever made an NFT. The optional server paints a copy of the picture again, the wallet
  takes only a JPEG, and the page paints its pixels. See
  [decision 0023](decisions/0023-pictures-of-nfts-are-painted-again.md).
- Collections that nobody vouches for wait outside the gallery, without pictures and without web addresses. See
  [decision 0024](decisions/0024-unknown-collections-wait-outside.md).
- A transfer that would take anything besides the item is not prepared.
- Kiwi asks collections who may take the user's NFTs, and says what that answer is based on. Taking a permission back is
  tried out first. See [decision 0028](decisions/0028-who-may-take-nfts.md).

**Websites**

- A website sees the one account that the user has chosen for it, and only after they said so. The permission is for
  exactly this origin, and the user can change or end it. See [decision 0018](decisions/0018-what-a-website-may-do.md).
- Chrome says which website is asking. Nothing that a page says about itself counts.
- Nothing is approved automatically. Every signature, every transaction and every change of the network needs a yes in
  Kiwi's own window, and that button does not work in the first moment.
- The window shows what a transaction would really change, found out by trying it. What would fail cannot be approved. See
  [decision 0019](decisions/0019-what-the-user-sees-before-a-yes.md).
- What is on the screen is what gets signed. Data that Kiwi cannot read is called unreadable.
- `eth_sign`, EIP-7702 delegation and everything that Kiwi does not know is refused.
- Two scripts run inside websites. They hold nothing, import nothing, and can only pass messages on. See
  [decision 0017](decisions/0017-how-websites-talk-to-kiwi.md).

**Apps outside the browser**

- Everything that an app asks goes through the same queue, window and rules as the requests of websites. See
  [decision 0026](decisions/0026-apps-outside-the-browser.md).
- Nobody can say who an app is. Kiwi repeats what it says as its own words, and never vouches for it.
- Only the user can start a connection, by pasting a link. It is good for five minutes and for one question.
- Everything between an app and Kiwi is encrypted with a key that only the two of them have. A message that somebody has
  changed is thrown away.
- An app that gets no yes for about a week is disconnected. Kiwi talks to the relay only while the wallet is unlocked and
  something is connected.
- `packages/walletconnect` cannot reach a key of an account. Two of its files reach a server, each only its own. See
  [decision 0025](decisions/0025-a-walletconnect-client-of-our-own.md).

**Networks**

- A server is used only with HTTPS or on this computer, and only after it has said the right chain ID.
- An added network can never replace a built-in one.
- The user's own server is used alone. Its address is encrypted, and screens show only the host.
- Nothing is asked while the wallet is locked. See [decision 0010](decisions/0010-default-servers.md).
- Only the account in use is asked about. The search for old Kiwi 3.0 accounts asks about up to 20 addresses together,
  and the screen says so first.

**Optional server**

- Nothing is asked until the user enters the address of a server, and then only for accounts that they connect.
- What an account signs to connect names this server and works once. The wallet writes the text itself.
- Names, settings and connections for other devices are encrypted before they leave, with keys that come from the recovery
  phrase. See decisions [0015](decisions/0015-names-on-several-devices.md) and
  [0027](decisions/0027-connections-on-other-devices.md).
- No column of the database can hold a secret of a wallet, and a test looks for one. Leaving deletes every row.
- The logs contain no address, session or name. A test with the real programs searches them.
- Permissions to take tokens or NFTs can only be taken back in Kiwi's own screens. Giving one needs a website or an app
  that asks for it.

**Extension**

- `storage.local` is readable by content scripts unless that is switched off. The extension limits it to its
  own pages before it stores a vault there.
- It asks for two permissions: `storage` for the vault, and `alarms` for the auto-lock. A third one, `notifications`,
  is asked for only when the user turns messages on. Its two scripts on all websites with HTTPS are why Chrome warns that
  it could read and change data there.
- The list of transfers, of tokens and of connected websites and apps is part of the encrypted vault. So are the address of
  the optional server and the sessions there.
- The service worker answers Kiwi's own pages and, through a separate door, websites. Chrome says who is asking. Requests
  that open the vault or change a setting are not behind that second door.
- Addresses and account names stay out of the browser history. Chrome keeps the address and title of every
  page there, and may sync them.

**Optional contracts**

- An ordinary account never needs them, and the wallet does not use them yet. Nobody has audited them, so the script puts
  them on Sepolia only.
- Whoever has the key of an account for savings can pay within its limits at once. Everything else is announced and waits
  for three days, during which the owner can cancel it. See [decision 0029](decisions/0029-an-account-for-savings.md).
- Guardians can give such an account a new owner after seven days. The owner can cancel that, unless every guardian agrees.
  See [decision 0030](decisions/0030-who-has-the-last-word.md).
- No contract can be upgraded, and nobody at Kiwi has any right over somebody's account.

## Content security policy

Each phase opens only what it needs.

| Directive     | Now                                                                | Later     |
| ------------- | ------------------------------------------------------------------ | --------- |
| `default-src` | `'none'`                                                           | No change |
| `script-src`  | `'self'`                                                           | No change |
| `style-src`   | `'self'`                                                           | No change |
| `connect-src` | Service worker: HTTPS and WSS, plus this computer. Pages: `'none'` | No change |
| `img-src`     | `'self'`. Pictures of NFTs are painted, not loaded                 | No change |

Users can add any server, so the service worker may connect to any address with HTTPS. There the policy no longer
stops a leak, and the `wallet-core` boundary carries that weight. The pages have a stricter policy of their own.
They see passwords and phrases, and cannot connect to anything.

## What Kiwi cannot protect against

- Malware, a hostile browser, or someone using the device while the wallet is unlocked.
- Memory that the operating system writes to disk by itself, when it runs low or hibernates. Disk encryption
  helps here.
- A user who types their recovery phrase into a fake site.
- A user who approves a harmful request after seeing the warnings. Nobody can take back what a network has processed.
- A malicious release of Kiwi, or of one of its dependencies, that is not noticed in time.
- Bugs in the contracts and dApps the user interacts with. This includes Kiwi's own optional contracts.
- A contract that behaves differently when it is only being tried out, or a server that lies about the result. The window
  shows the most likely effect, not a promise.
