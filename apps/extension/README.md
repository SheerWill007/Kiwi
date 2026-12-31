# Kiwi extension

The wallet itself. It creates, imports, backs up and locks accounts, connects to networks, shows balances and NFTs, sends
and receives, and answers websites and apps. With the [optional server](../../backend/README.md) it also shows prices,
payments that arrived, and who may spend a token.

| Folder            | What it is                                                                                                                              |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app`         | The pages. `popup.html` is the small window, `wallet.html` a full tab. Same screens in both                                             |
| `src/background`  | The service worker, the only part that opens the vault and asks servers                                                                 |
| `src/protocol.ts` | Every request a page can make, and the check that it is well formed                                                                     |
| `test`            | The screens and the service worker together, in a simulated browser                                                                     |
| `e2e`             | The built extension in real Chrome, with a real blockchain node on this computer. The test in `server.services.ts` adds the real server |

[Decision 0008](../../docs/decisions/0008-how-the-extension-keeps-a-wallet-open.md) explains how the parts work
together, and [decision 0012](../../docs/decisions/0012-from-a-wish-to-a-confirmed-transfer.md) how a transfer goes
through them.

Apps connect through WalletConnect only if the extension was built with `KIWI_WALLETCONNECT_PROJECT_ID`, from the
environment or from `.env` in the main folder. The tests use an ID and a relay of their own.

## Rules for screens

- Fields that take a secret use the parts in `src/app/fields.tsx`. They keep the text away from spell check,
  which can send it to Google, and from the files Chrome uses to restore pages.
- Nothing about the user belongs in the address or the title of a page. Chrome keeps both in the browser
  history. Use a position (`/accounts/1`), never an address or a name.
- The address of a server can hold a personal key. Show only its host.
- An amount in a list may be shortened, but never rounded up. Before somebody approves, show every digit.
- An answer from the service worker can get lost. `src/app/client.ts` lists the requests that may be repeated.
- Amber means risk or a mistake. Lime marks the one next step.
