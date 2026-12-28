import type { News } from '@kiwi-wallet/blockchain-sdk';

import type { NewsSource } from './services.ts';

export type NewsEvent = Extract<News, { notify: boolean }>['kind'];

interface Needs {
  /** What to listen to now. `null` while the wallet is locked or its account is not connected. */
  readonly source: () => Promise<NewsSource | null>;
  /** Asks to be called again in a while, even if the browser has stopped the service worker by then. */
  readonly retryLater: () => void;
  /** Lets open pages load everything again. */
  readonly refreshPages: () => void;
  /** Shows a message of the browser. */
  readonly notify: (event: NewsEvent) => void;
}

/**
 * Listens for news while the wallet is open. The returned function has to be called whenever something may have
 * changed. It keeps a connection that is still right, and ends every other one, above all when the wallet locks.
 */
export function followNews({ source, retryLater, refreshPages, notify }: Needs) {
  let current: { readonly key: string; readonly end: () => void } | undefined;
  let calls = 0;

  return async (): Promise<void> => {
    const call = ++calls;
    const wanted = await source();
    // Only the latest call knows how things stand.
    if (call !== calls || current?.key === wanted?.key) return;
    const last = current;
    current = undefined;
    last?.end();
    if (!wanted) return;

    const { key, listen } = wanted;
    const end = listen(
      (news) => {
        refreshPages();
        if ('notify' in news && news.notify) notify(news.kind);
      },
      () => {
        if (current?.key !== key) return;
        current = undefined;
        retryLater();
      },
    );
    current = { key, end };
  };
}
