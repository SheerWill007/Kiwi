import type { NewsEvent } from './news.ts';

/**
 * What the messages of the browser say. Others can read them on a screen, so there is no amount, no name and no
 * address in them. They come from the optional server, so they do not claim more than that there is something to see.
 */
const TEXT: Record<NewsEvent, { title: string; message: string }> = {
  transfers: { title: 'A new payment', message: 'Open Kiwi to see it.' },
  transaction: {
    title: 'A transaction is finished',
    message: 'Open Kiwi to see what became of it.',
  },
  approvals: {
    title: 'Somebody may spend a token',
    message: 'If that was not you, open Kiwi and take the permission back.',
  },
};
const PAGE: Record<NewsEvent, string> = {
  transfers: 'activity',
  transaction: 'activity',
  approvals: 'permissions',
};

/** Shows a message, if the user has allowed that. A newer one of the same kind takes the place of an older one. */
export function showNotification(event: NewsEvent): void {
  // Chrome only offers this once the user has given the permission.
  const { notifications } = chrome as Partial<typeof chrome>;
  void notifications?.create(event, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
    ...TEXT[event],
  });
}

let isListening = false;

/** Opens the right page when the user clicks on a message. */
export function openPageOnClick(): void {
  const { notifications } = chrome as Partial<typeof chrome>;
  if (isListening || !notifications) return;
  isListening = true;
  notifications.onClicked.addListener((event) => {
    const page = PAGE[event as NewsEvent] as string | undefined;
    void notifications.clear(event);
    void chrome.tabs.create({ url: chrome.runtime.getURL(`wallet.html#/${page ?? ''}`) });
  });
}
