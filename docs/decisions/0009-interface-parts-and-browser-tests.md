# 0009: Interface parts, and tests in real Chrome

Status: accepted

## Interface parts

The controls follow shadcn/ui: we own the code, and an accessible library does the hard part. shadcn/ui
offers two libraries for that. **Radix** adds `<style>` elements to the page for dialogs and menus, and our
content security policy blocks those. **Base UI** does not need them, so Kiwi uses Base UI.

Steps are screens rather than dialogs. A popup is small, and it closes as soon as the user clicks elsewhere.
Anything that takes a while opens in a full tab for the same reason.

## Tests in real Chrome

`pnpm test:e2e` uses the built extension in the installed Chrome, from creating a wallet to restoring a
backup. It finds everything by the name a screen reader would use. At the end it closes Chrome and searches
everything Chrome wrote to disk for passwords, phrases, keys, addresses and account names.

That search paid off at once. It found a password in the session-restore files, account addresses in the browser
history, and an erased vault in Chrome's storage. No other test could have noticed them.

The usual tool for this, Puppeteer, depends on `chromium-bidi`. Our supply-chain rules refused that package,
because its new version had lost its publisher verification. A small driver of our own does what we need.

## Cost

- We maintain the driver, about 300 lines.
- Contributors need Chrome for this one test, and since Phase 5 also Foundry
  ([decision 0012](0012-from-a-wish-to-a-confirmed-transfer.md)). It is not part of `pnpm check`.
