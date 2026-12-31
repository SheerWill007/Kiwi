import { cn } from '@kiwi-wallet/ui';
import { type ReactNode, useEffect, useState } from 'react';

import type { AskerView } from '../protocol.ts';

/** How a website is called on screen. One without encryption exists only on this computer, and shows it. */
export const siteName = (origin: string): string => origin.replace(/^https:\/\//, '');

/** Whoever asks, in a sentence. What an app calls itself is not a fact. */
export function nameAsker(asker: AskerView): string {
  if (asker.kind === 'site') return siteName(asker.origin);
  const name = asker.origin === null ? asker.name : siteName(asker.origin);
  return name === '' ? 'An app' : `An app that calls itself ${name}`;
}

/** Who is asking. The browser says which website it is, and that is the one thing here that no website can choose. */
export const Asker = ({ asker, note }: { readonly asker: AskerView; readonly note?: string }) =>
  asker.kind === 'site' ? (
    <Named by="Website" name={siteName(asker.origin)} note={note} isSure />
  ) : (
    <Named by="App, through WalletConnect" name={asker.name || 'No name'} note={note}>
      {asker.origin === null
        ? 'It does not name a website.'
        : `It says that it is ${siteName(asker.origin)}.`}
    </Named>
  );

interface NamedProps {
  readonly by: string;
  readonly name: string;
  readonly note: string | undefined;
  readonly isSure?: boolean;
  readonly children?: ReactNode;
}

const Named = ({ by, name, note, isSure = false, children }: NamedProps) => (
  <div className={cn('border-l-2 pl-3.5', isSure ? 'border-kiwi' : 'border-edge')}>
    <p className="text-sm text-moss">{by}</p>
    <p className={cn('text-lg leading-snug font-medium', isSure ? 'break-all' : 'break-words')}>
      {name}
    </p>
    {children !== undefined && <p className="break-words">{children}</p>}
    {note !== undefined && <p className="mt-0.5 text-sm text-moss">{note}</p>}
  </div>
);

const SETTLE = 600;

/**
 * Whether the user has had a moment to see what is on the screen. A website can make somebody click fast at the place
 * where Kiwi's button is about to appear. So the button does not work until the same thing has been visible for a
 * moment, in a window that has the focus.
 */
export function useSettled(what: string | undefined): boolean {
  const [seen, setSeen] = useState<string>();
  useEffect(() => {
    if (what === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      clearTimeout(timer);
      setSeen(undefined);
      if (!document.hasFocus()) return;
      timer = setTimeout(() => {
        setSeen(what);
      }, SETTLE);
    };
    start();
    window.addEventListener('focus', start);
    window.addEventListener('blur', start);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', start);
      window.removeEventListener('blur', start);
    };
  }, [what]);
  return what !== undefined && seen === what;
}
