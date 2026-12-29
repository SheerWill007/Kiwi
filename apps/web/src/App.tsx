import { Button, Logo, Notice, SeedRing } from '@kiwi-wallet/ui';
import { type ReactNode, useState } from 'react';

import { version } from '../package.json';
import { Account } from './Account.tsx';
import { explain, type Provider, useConnection, useKiwi } from './kiwi.ts';

/** This site never handles keys. See docs/decisions/0007-keys-only-in-the-extension.md. */
export function App() {
  const kiwi = useKiwi();
  return (
    <div className="relative isolate flex min-h-dvh flex-col overflow-hidden px-5 sm:px-12 lg:px-24">
      <SeedRing className="fixed top-1/2 left-[58%] -z-10 hidden size-[118vmin] -translate-y-1/2 text-panel md:block" />

      <header className="flex min-h-25 items-center justify-between py-8">
        <Logo />
        <span className="text-sm text-moss">Version {version}</span>
      </header>

      {kiwi ? <WithKiwi kiwi={kiwi} /> : <WithoutKiwi />}
    </div>
  );
}

function WithKiwi({ kiwi }: { readonly kiwi: Provider }) {
  const connection = useConnection(kiwi);
  if (!connection) return <SeedRing isBusy className="m-auto size-24" />;
  const { account, chainId } = connection;
  return account === undefined ? (
    <Connect kiwi={kiwi} />
  ) : (
    // Nothing about one account or network may be shown for another.
    <Account
      key={`${account} ${String(chainId)}`}
      kiwi={kiwi}
      account={account}
      chainId={chainId}
    />
  );
}

interface PageProps {
  readonly title: string;
  readonly intro: string;
  readonly children: ReactNode;
}

const Page = ({ title, intro, children }: PageProps) => (
  <main className="my-auto flex max-w-xl flex-col gap-8 py-12">
    <div className="flex flex-col gap-4">
      <h1 className="text-4xl leading-[1.1] font-medium tracking-tight text-balance sm:text-5xl">
        {title}
      </h1>
      <p className="text-lg leading-relaxed text-pretty text-moss">{intro}</p>
    </div>
    {children}
    <Notice>
      This site never asks for a recovery phrase, a private key or your Kiwi password. If a page
      that looks like it does, close that page.
    </Notice>
  </main>
);

const WithoutKiwi = () => (
  <Page
    title="Your keys belong in the extension"
    intro="Kiwi’s wallet is a browser extension. Once you have it, this site can show you what is in an account and ask Kiwi to send something."
  >
    <p>
      <a
        href="https://github.com/SheerWill007/Kiwi#extension"
        rel="noreferrer"
        className="font-medium text-kiwi underline underline-offset-4 hover:text-chalk"
      >
        How to get the extension
      </a>
    </p>
    <section aria-labelledby="why" className="flex flex-col gap-2">
      <h2 id="why" className="text-lg font-medium">
        Why not here?
      </h2>
      <p className="leading-relaxed text-pretty text-moss">
        Whoever runs a website can change its code at any moment, even for a single visitor. An
        extension is a package: everyone gets the same one, and it changes only with a new release.
      </p>
    </section>
  </Page>
);

function Connect({ kiwi }: { readonly kiwi: Provider }) {
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const connect = () => {
    setBusy(true);
    setProblem(undefined);
    kiwi
      .request({ method: 'eth_requestAccounts' })
      .catch((error: unknown) => {
        setProblem(explain(error));
      })
      .finally(() => {
        setBusy(false);
      });
  };
  return (
    <Page
      title="Connect Kiwi"
      intro="This site gets to see the one account that you choose in Kiwi. It can’t move anything. For that, Kiwi asks you every time."
    >
      <div className="flex flex-col items-start gap-3">
        <Button aria-disabled={isBusy || undefined} onClick={isBusy ? undefined : connect}>
          <span aria-live="polite">{isBusy ? 'Look at the window of Kiwi…' : 'Connect'}</span>
        </Button>
        {problem !== undefined && <p role="alert">{problem}</p>}
      </div>
    </Page>
  );
}
