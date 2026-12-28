import { Logo, Notice, SeedRing } from '@kiwi-wallet/ui';

import { version } from '../package.json';

/** This site never handles keys. See docs/decisions/0007-keys-only-in-the-extension.md. */
export function App() {
  return (
    <div className="relative isolate flex min-h-dvh flex-col overflow-hidden px-5 sm:px-12 lg:px-24">
      <SeedRing className="absolute top-1/2 left-[58%] -z-10 hidden size-[118vmin] -translate-y-1/2 text-panel md:block" />

      <header className="flex min-h-25 items-center justify-between py-8">
        <Logo />
        <span className="text-sm text-moss">Version {version}</span>
      </header>

      <main className="my-auto flex max-w-xl flex-col gap-8 py-12">
        <div className="flex flex-col gap-4">
          <h1 className="text-4xl leading-[1.1] font-medium tracking-tight text-balance sm:text-5xl">
            Your keys belong in the extension
          </h1>
          <p className="text-lg leading-relaxed text-pretty text-moss">
            Kiwi’s wallet is a browser extension. One day this site will connect to it and show you
            what is in your accounts. It can’t do anything yet.
          </p>
        </div>

        <Notice>
          This site never asks for a recovery phrase, a private key or your Kiwi password. If a page
          that looks like it does, close that page.
        </Notice>

        <section aria-labelledby="why" className="flex flex-col gap-2">
          <h2 id="why" className="text-lg font-medium">
            Why not here?
          </h2>
          <p className="leading-relaxed text-pretty text-moss">
            Whoever runs a website can change its code at any moment, even for a single visitor. An
            extension is a package: everyone gets the same one, and it changes only with a new
            release.
          </p>
        </section>
      </main>
    </div>
  );
}
