# Kiwi extension

The wallet itself. It creates, imports, backs up and locks accounts, and connects to networks. It cannot show
balances or send yet.

| Folder            | What it is                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------- |
| `src/app`         | The pages. `popup.html` is the small window, `wallet.html` a full tab. Same screens in both |
| `src/background`  | The service worker, the only part that opens the vault and asks servers                     |
| `src/protocol.ts` | Every request a page can make, and the check that it is well formed                         |
| `test`            | The screens and the service worker together, in a simulated browser                         |
| `e2e`             | The built extension in real Chrome                                                          |

[Decision 0008](../../docs/decisions/0008-how-the-extension-keeps-a-wallet-open.md) explains how the parts work
together.

## Rules for screens

- Fields that take a secret use the parts in `src/app/fields.tsx`. They keep the text away from spell check,
  which can send it to Google, and from the files Chrome uses to restore pages.
- Nothing about the user belongs in the address or the title of a page. Chrome keeps both in the browser
  history. Use a position (`/accounts/1`), never an address or a name.
- The address of a server can hold a personal key. Show only its host.
- Amber means risk or a mistake. Lime marks the one next step.
