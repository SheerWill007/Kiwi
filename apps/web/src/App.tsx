import { FoundationNotice, KiwiMark, Logo } from '@kiwi-wallet/ui';

import { version } from '../package.json';

export function App() {
  return (
    <div className="relative isolate flex min-h-dvh flex-col overflow-hidden px-6 py-6 sm:px-12 sm:py-10">
      <KiwiMark className="absolute -top-1/4 -right-1/3 -z-10 h-[150%] text-panel sm:right-0" />

      <header className="flex items-center justify-between">
        <Logo />
        <span className="text-sm text-moss">Version {version}</span>
      </header>

      <main className="my-auto flex max-w-2xl flex-col gap-10 py-12">
        <FoundationNotice />
        <section aria-labelledby="extension-first" className="flex flex-col gap-2">
          <h2 id="extension-first" className="text-lg font-medium">
            The browser extension comes first
          </h2>
          <p className="max-w-prose leading-relaxed text-moss">
            Whoever runs a website can change its code at any time. Kiwi’s main wallet will be the
            extension, and this web app will be the second choice.
          </p>
        </section>
      </main>
    </div>
  );
}
