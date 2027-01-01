# Threat model

Who might attack a Kiwi user, how, what stops them, and what risk is left. Each defence names the
phase that builds it. Defences in bold, **P1** to **P10**, exist now; everything else is a plan.

This page is reviewed at the end of every phase. A defence only counts once a test shows it working.

## Assumptions

- The operating system and browser do what they claim.
- Attackers can read all of Kiwi's source code.
- Attackers can run any website, RPC node, token contract or browser tab.
- Anything the Kiwi backend stores or sees will leak one day.

## T1. Key exposure

An attacker obtains the recovery phrase, a private key or the unlocked data key.

- **Stolen vault file:** Argon2id makes guessing slow, and AES-256-GCM detects changes (**P2**).
- **Weakened settings:** Argon2id settings are authenticated and bounded, so a tampered vault is refused (**P2**).
- **Bug that sends a key out:** `wallet-core` cannot import or call anything that reaches the network (**P1**).
- **Secrets in logs or error reports:** errors never repeat what was typed, and objects that hold a key print
  nothing (**P2**).
- **Injected script:** strict content security policy, no raw HTML (**P1**). The pages that see passwords and
  phrases cannot connect to anything (**P4**).
- **Content script reads the vault:** `storage.local` limited to trusted contexts (**P3**).
- **Unattended device:** auto-lock, and the password is asked again before showing a secret (**P3**).
- **Secrets left behind by the browser:** no spell check, no saved form text. A test in real Chrome searches the
  disk for them (**P3**).
- **An erased wallet that is still there:** erasing deletes Chrome's storage files, not just the entry (**P3**).
- **A page that asks for too much:** pages cannot open the vault, and the service worker lets only Kiwi's own pages ask
  about it (**P3**). Websites have a door of their own, and nothing about the vault is behind it (**P7**).
- **Left over:** malware on an unlocked device, a weak password, and memory JavaScript cannot erase. Someone who
  can write to the device can put back an older vault, and Kiwi cannot tell. The Argon2id library has had no
  independent audit.

## T2. Malicious dApps

A website tries to read accounts, get a harmful signature, or wear the user down with requests.

- No accounts are visible until the user connects that exact origin, and then only one (**P7**).
- Every request needs its own approval, in Kiwi's window, not the page (**P7**).
- **A button that says one thing and does another:** Kiwi tries every transaction out and shows what would leave, what
  would arrive and who could take something later. The website's words do not appear there (**P7**).
- Unlimited token approvals, whole collections, permissions for somebody who is no app, and unreadable data need a second
  confirmation (**P7**).
- Only a fixed list of methods is accepted, and every message is validated (**P7**).
- **Wearing the user down:** one pending request per origin at a time. The user can silence a website, and after the
  third no, it cannot open the window any more for a while (**P7**).
- **A click that the user did not mean:** the button for yes works only after a moment in a window with the focus
  (**P7**).
- **A page in the background that slips in its question:** it waits until the user comes back to it (**P7**).
- **Another script or a frame in the page:** cannot listen to the line between Kiwi's scripts, nor use it (**P7**).
- **An app that comes through WalletConnect to get around all of this:** it lands in the same queue and the same window, and
  the tests for websites run for apps as well (**P9**).
- **A flood of messages from an app:** more than a person could answer are thrown away, and questions that nobody has
  answered in time go away by themselves (**P9**).
- **A signature that is a payment:** Kiwi reads payments by signature (EIP-3009) and shows them as what they are (**P9**).
- **An old permission for a marketplace that thieves can use later:** Kiwi asks the collections of the user who may take
  something, marks contracts with a known flaw, and takes permissions back (**P9**).
- **Left over:** the user approves a harmful request that looks reasonable. A contract can notice that it is only being
  tried out, and behave differently later. Some have permissions of their own kind, which Kiwi does not know. It also has
  no list of dangerous websites. Somebody who may take an NFT, but whom Kiwi has no reason to ask about, does not turn up.

## T3. Phishing

A fake Kiwi site or prompt asks for the recovery phrase, or a fake dApp copies a real one.

- Approvals show the origin reported by the browser. Names with letters of other alphabets are shown in the way that
  nobody can mistake, with a warning (**P7**).
- A message that signs in to another website than the one that asks is called dangerous (**P7**).
- **A link from a stranger:** websites cannot open one in Kiwi. The user has to paste it, and the screen says that a link
  from somebody else is a trap (**P9**).
- **An app that pretends to be a well-known one:** Kiwi shows its name and address as its own words, and says that it cannot
  check them. It warns if WalletConnect's server has seen the app somewhere else, or if others have reported it. Signing in
  to a website always needs a second confirmation there (**P9**).
- Kiwi never asks for the recovery phrase except on the import screen, and says so (**P3**).
- The website never asks for any secret, and says so (**P3**).
- **Left over:** a user who types the phrase into a fake site. No wallet can undo that. A website can draw a window that
  looks like Kiwi's inside its page. A user who pastes the link of a thief is connected with a thief, and nobody can tell
  them who it is.

## T4. Dishonest RPC nodes

A node lies, censors or watches.

- **Wrong network:** a node has to say its chain ID before Kiwi asks it anything else, and again every minute
  (**P4**).
- **A network that pretends to be another:** added networks cannot have the chain ID or the name of one that is
  already there, and their page shows the chain ID (**P4**).
- **Nonsense, endless answers, redirects:** count as no answer, and the next node is asked (**P4**).
- **Tampering in transit:** HTTPS only, except on this computer (**P4**).
- **Swapped transaction:** signing is local, and the returned hash is compared with our own (**P5**).
- **Absurd fees:** the most a transfer can cost is shown, and is part of what gets signed. A fee far above the usual
  one on a built-in network needs a second confirmation (**P5**).
- **A node that denies knowing a transfer:** Kiwi only ever sends the same signed transaction again, so nobody pays
  twice (**P5**).
- **Outage:** every built-in network has a second node from another operator (**P4**).
- **Left over:** false balances, false fees, false simulation results, and a node that links an IP address to
  accounts. Kiwi does not compare the answers of two nodes.

## T5. Fake token metadata

A token copies the name, symbol or logo of a real one, or hides text tricks in its name.

- Metadata is treated as untrusted text: length limits, control and direction characters removed (**P5**).
- Tokens are identified by address, and unverified ones are marked (**P5**).
- A name that looks like a known one is called out, also with letters of other alphabets (**P5**).
- A token that would not arrive is not sent, and one that keeps a part for itself is called out (**P5**).
- **HTML, scripts or an SVG in an NFT:** all words are shown as text, and pictures are painted again from a copy, so
  only pixels arrive. A test in real Chrome tries each of these (**P1** policy, **P8**).
- **A file made to break whoever opens it:** the server reads only PNG and JPEG, with limits for size and memory, and
  the wallet takes only a JPEG that the server has made (**P8**).
- **An NFT that is called "Visit … to claim":** unknown collections wait outside the gallery, without pictures and web
  addresses (**P8**).
- **A copy of a well-known NFT:** unknown collections stay marked. If a website brings an NFT, Kiwi says that it cannot
  tell, and shows the address of the collection (**P8**).
- **A collection that steals when somebody sends its item:** every transfer is tried out, and Kiwi does not prepare one
  that takes more than the item (**P8**).
- **A contract that wastes the money of whoever wants to get rid of its item or token:** a transfer that takes far more
  work than any honest one is called out. If that is expensive, it needs a second confirmation (**P8**).
- **Left over:** a convincing name on a token or an NFT the user adds anyway. The mark of a marketplace can be wrong,
  and taking out web addresses does not find every trick.

## T6. Replay attacks

A valid signature is used twice, or on another network.

- Every transaction is signed for one chain ID (**P2**).
- Typed data that names a different chain than the active one is refused (**P2**). Typed data that names none
  gets a warning (**P7**).
- Signing in to the optional server uses a code that works once and expires after five minutes. The signed text names
  the server and the purpose, so it is worthless elsewhere (**P6**).
- A message of an app that the relay brings twice counts once (**P9**). The proof with which Kiwi introduces itself to the
  relay is good for that relay and one day (**P9**).
- An operation of an account for savings is signed for one account, one network and one number, and covers its fees as
  well (**P10**).
- **Left over:** contracts that check signatures badly.

## T7. Signature confusion

The user thinks they are signing one thing and signs another.

- `eth_sign` is refused, because it can hide a transaction (**P7**).
- Nothing in `wallet-core` signs a bare hash (**P2**).
- `personal_sign` always adds the standard prefix, so it cannot be a transaction (**P2**).
- Typed data must match its types exactly, so nothing on screen can be left out of the signature (**P2**).
- Typed data is decoded and shown field by field, from the same data that gets signed. Permits are shown as token
  approvals (**P7**).
- Fields that the signature does not cover are dropped before anybody sees them (**P7**).
- Characters that nobody would see, or that turn the text around, are written out (**P7**).
- EIP-7702 delegation requests from dApps are refused (**P7**).
- Data Kiwi cannot decode is labelled as unreadable, never shown as harmless (**P7**).
- **Left over:** typed data that is readable but misleading.

## T8. Transaction tampering

Something changes the transaction between approval and signing.

- The summary is read from the finished transaction. Exactly that one gets signed, and only once (**P5**).
- `wallet-core` checks sender and chain ID again before signing (**P2**).
- An unknown or missing field stops the signature. It could turn a transaction into something else (**P2**).
- A website decides neither the fee, nor the number, nor the network of a transaction. A field that Kiwi does not know is
  refused (**P7**).
- Copied addresses are checked for a valid checksum (**P5**).
- **Left over:** a compromised build of the extension, and clipboard malware the user does not notice.

## T9. Address poisoning

An attacker sends dust from an address that looks like one the user knows, hoping it gets copied.

- Warns when a recipient closely matches a known address but is not the same, and shows both (**P5**).
- Warns on first-time recipients (**P5**).
- Offers the addresses of earlier transfers, so that nobody has to copy them from somewhere (**P5**).
- Every account has a ring drawn from its address. An address with the same ends has a different ring (**P3**).
- Shows full addresses at the approval step (**P5**).
- Without the optional server, the history shows only what the user sent, so nobody else can put an address there
  (**P5**).
- With it, transfers of nothing and tokens that Kiwi does not know never get into the history. A payment from an
  address that looks like a known one is marked (**P6**).
- **Left over:** the user ignores the warning.

## T10. Supply-chain attacks

A dependency, build tool, CI action or release is compromised.

- Package versions must be at least 3 days old, and this is re-checked on every install (**P1**).
- Lockfiles are committed, and CI installs only what they list (**P1**).
- Dependency install scripts are blocked unless reviewed (**P1**).
- CI actions and container images are pinned by hash (**P1**).
- `wallet-core` may import only approved functions from approved packages (**P1**, **P2**).
- A test lists everything the bundled `wallet-core` can reach, dependencies included (**P2**).
- Dependency audits, licence checks and secret scanning run in CI (**P1**).
- Reproducible extension builds and signed releases (P12).
- The networking code is our own: one file for nodes and the optional server, and two for WalletConnect. A test lists
  everything that the service worker can reach (**P4**, **P6**, **P9**).
- WalletConnect works without any package of the company behind it, and lint refuses to import one (**P9**).
- The tests of the contracts use the official EntryPoint, byte for byte. Its address is a hash of its code (**P10**).
- The two scripts that run inside websites import nothing. A test lists what they can reach, and that nothing else runs
  there (**P7**).
- **Left over:** a malicious release nobody notices within 3 days. The service worker also runs
  `wallet-core` beside networking code, so a bad dependency there could send out an unlocked key.
  [Decision 0020](decisions/0020-one-service-worker-for-keys-and-websites.md) explains why a separate place for signing
  would not change that.

## T11. Compromised web host

Whoever controls the web app's server serves code that steals keys.

- The web app has no keys and never asks for any, so there is nothing to steal there (**P3**).
- The extension treats it like every other website. Whoever controls it can only ask, as any website can (**P7**).
- **Left over:** the host can still show a fake form. Only the user can refuse to fill it in.

## T12. Service worker shutdown

The browser stops the service worker mid-request.

- The unlocked data key lives in `storage.session`, never on disk (**P3**), and so do the requests of websites
  (**P7**).
- A stop between two writes leaves the wallet saved, and at worst locked (**P3**).
- A transfer is stored before it is sent, and a page that asks twice gets the same transaction. A stop at any moment
  cannot make anybody pay twice (**P5**).
- A request that was not approved before a restart is asked again, never assumed (**P7**).
- An answer that did not reach its page is delivered when Kiwi runs again. A test in real Chrome stops it at many moments
  after a yes (**P7**).
- The connection to the relay ends with the service worker. Chrome calls every 30 seconds while something is connected, and
  Kiwi then connects again and gets what came in between (**P9**).
- What an app says counts as taken only after what it changes was stored. So the relay brings it again after a stop, or while
  the wallet is locked (**P9**).
- **Left over:** closing the browser drops pending requests, which is the safe outcome.

## T13. Privacy leaks

Someone links addresses to each other or to a person.

- No analytics (**P1**), and no addresses in the logs of the server (**P6**).
- Addresses and account names stay out of the browser history and off the disk (**P3**).
- Users can choose their own RPC node, and Kiwi then asks no other (**P4**).
- Usually one company sees which accounts belong together, not one per network (**P4**).
- Nothing is asked while the wallet is locked (**P4**).
- Only the account in use is asked about, not all of them (**P5**).
- The lists of transfers and tokens are encrypted. A test in real Chrome searches the disk for a recipient (**P5**).
- The addresses of a user's own nodes are encrypted, because they often contain a key (**P4**).
- Every account connects to the optional server by itself, and the server stores no link between them (**P6**).
- Leaving the server deletes everything there, and so do 90 days without a visit (**P6**).
- A website sees one account, never several that belong together, and always the same network until it is connected
  (**P7**).
- It hears only about its own changes, not that something else has happened in the wallet (**P7**).
- The list of connected websites is encrypted (**P7**), and so is that of apps (**P9**).
- The name by which the relay knows a wallet is made up, and thrown away with the last connection (**P9**).
- **The creator of an NFT who wants to know who looks at it:** neither the wallet nor the server ever opens an address
  from its metadata. A test with the real programs counts the visits on such a website, and there are none (**P8**).
- Which NFT somebody looks at stays out of the browser history, and off the disk (**P8**).
- What the user's devices tell each other about websites and apps is encrypted, and its size says little (**P9**).
- **Left over:** every website can see that Kiwi is installed. The relay of WalletConnect learns the IP address, and when
  somebody uses a connection. RPC nodes and the optional backend see the addresses they
  are asked about, and a recipient or a transaction before the user approves. A server that looks for NFTs passes on the
  addresses of its accounts to Alchemy, without their IP addresses. Accounts that are used one after the other come from
  the same IP address. Everything on a blockchain is public.

## T14. A dishonest optional server

Somebody runs a server to trick or watch its users, or breaks into one.

- **Harmful signature:** the wallet signs only a text that it wrote itself, and takes nothing but a code and two times
  from the server. A code that is anything else is refused (**P6**).
- **Invented NFTs:** the wallet asks the blockchain whose something is, and shows nothing that is not confirmed
  (**P8**).
- **A picture that is something else, or claims to be huge:** what is no JPEG of at most 640 pixels on a side is thrown
  away, and the rest is only pixels (**P8**).
- **False payments, prices and tokens:** they are only shown. Balances come from the user's own nodes, every amount is
  shown next to its value, and whether a token is verified is decided in the wallet (**P6**).
- **Reading names, settings and connections:** they arrive encrypted. The server can neither read nor change them (**P6**,
  **P9**).
- **Bringing back old settings:** the version is part of the encryption, and nothing that a device knows gets lost if
  the server returns an older one (**P6**).
- **Ending connections, or mixing up devices:** a wish to end one can only come from a device of the user. The name of the
  device is part of the encryption, and an old wish means a connection that no longer exists (**P9**).
- **A stolen database:** contains no secret and no usable session, only which accounts connected, when, and what is
  public about them (**P6**).
- **A website that uses the session of a user:** sessions are no cookies, and changes are refused if they come from a
  website that is not on the list (**P6**).
- **Flooding:** limits for every client, for the size and for the time of a request (**P6**).
- **No server at all:** the wallet works the same, and a test switches the server off in the middle (**P6**).
- **Left over:** the server sees the IP address, which accounts connect, and when. From the times it can guess which
  ones belong together. It can hide a payment, a permission or an NFT from the list, or invent a payment. It can call a
  collection well known that is not, and show a wrong picture.

## T15. A stolen key of an account for savings

This is about the optional contracts. Somebody has the owner's key, or guardians want to take an account over.

- **Taking everything at once:** only payments within the limits work at once. The rest is announced and waits for three
  days, and the owner can cancel it (**P10**).
- **Getting around the limits:** permissions, calls to apps, NFTs, tokens without a limit and changes to the account all
  have to wait. The account signs nothing for apps, and it has no upgrades and no modules (**P10**).
- **Taking money through fees:** they have a limit of their own, however high the price of the gas is (**P10**).
- **Hiding one announcement among a thousand:** the owner can cancel all of them with one call (**P10**).
- **Cancelling the recovery again and again:** once every guardian agrees, nobody can cancel it, and nothing leaves the
  account (**P10**).
- **Guardians who want to steal, or who were tricked:** the owner has seven days to cancel. As long as one of them has not
  joined, they cannot stop a payment, nor keep the owner from replacing them (**P10**).
- **Creating the account of somebody else with other guardians:** its address depends on the whole setup (**P10**).
- **Taking over an ordinary address that points to the code (EIP-7702):** only the factory can set an account up (**P10**).
- **A stolen key of a curator:** a token that they add to the list counts only after a day (**P10**).
- **Left over:** the thief gets the limits every day until the guardians have acted, and somebody has to notice the
  announcement within three days. Nothing in Kiwi watches for that yet. All guardians together can take over an account.
  Nobody has audited the contracts.
