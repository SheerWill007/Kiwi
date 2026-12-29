import { useEffect, useState } from 'react';

/** How a website is called on screen. One without encryption exists only on this computer, and shows it. */
export const siteName = (origin: string): string => origin.replace(/^https:\/\//, '');

/** The website that asks, as the browser reports it. It is the one thing here that no website can choose. */
export function Site({ origin, note }: { readonly origin: string; readonly note?: string }) {
  return (
    <div className="border-l-2 border-kiwi pl-3.5">
      <p className="text-sm text-moss">Website</p>
      <p className="text-lg leading-snug font-medium break-all">{siteName(origin)}</p>
      {note !== undefined && <p className="mt-0.5 text-sm text-moss">{note}</p>}
    </div>
  );
}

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
