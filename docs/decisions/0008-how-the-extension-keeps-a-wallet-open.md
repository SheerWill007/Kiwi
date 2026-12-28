# 0008: How the extension keeps a wallet open

Status: accepted

## Context

Chrome stops the service worker after about 30 seconds without work, and starts it again when something
happens. Nobody wants to type a password that often, and the key to the vault must never be on disk.

## Decision

| What             | Where                    | Who can read it                    |
| ---------------- | ------------------------ | ---------------------------------- |
| Encrypted vault  | `chrome.storage.local`   | Kiwi's own pages, once it is saved |
| Key to the vault | `chrome.storage.session` | Kiwi's own pages, in memory only   |

- **Nothing important is remembered in the service worker**, only which servers worked a moment ago. Every request
  reads the storage and writes it once. If
  Chrome stops it between two writes, the wallet is saved, and at worst locked.
- **Pages never open the vault.** They send requests, and get back names and addresses. Lint and a test of
  the built files keep `wallet-core` out of them.
- **Only Kiwi's pages are answered.** Chrome says who the sender is. Each request must have exactly the
  fields it should have.
- **One request at a time**, so that two windows cannot undo each other's changes. Only the part of a request that
  waits for a server holds up nobody, so the lock works at once even if a server is slow.
- **Auto-lock** uses an alarm, which also wakes a stopped service worker. Computers sleep through alarms, so
  every request checks the time as well. A clock that was set back locks the wallet too.
- **A wallet is never replaced.** Creating or importing one fails while another is there, locked or not.
- **Erasing uses `storage.local.clear()`.** `remove()` leaves earlier versions of the vault in Chrome's files.

## Permissions

`storage` for the table above, and `alarms` for the auto-lock. Chrome shows no warning for either. We did not
ask for `idle`, which would also lock the wallet together with the computer.

## Cost

- Other Kiwi pages could read the key from session memory. They are our own code, but a script injected into
  one of them could too. The content security policy is there to prevent that.
- Unlocking blocks the service worker for about a second, so other requests wait.
- After a password change, Chrome's files can still hold the vault that the old password opens. Deleting it would
  leave a moment without any vault on disk, and a crash at that moment would lose the wallet.
