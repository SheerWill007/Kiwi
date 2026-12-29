import type { SitePush } from '../page/wire.ts';
import type { SitePage } from './site-memory.ts';
import type { WalletStorage } from './storage.ts';

/** The parts of the browser that connect Kiwi with websites, and with the user. Tests use a fake one. */
export interface SiteWindows {
  /** Shows the window where the user decides, or brings it to the front. */
  show(): Promise<void>;
  /** Says on Kiwi's icon how many websites are waiting. */
  count(requests: number): Promise<void>;
  /** Tells a page something. `false` if the page is gone, or does not listen right now. */
  push(page: SitePage, message: SitePush): Promise<boolean>;
}

const WIDTH = 392;
const HEIGHT = 720;
const PAGE = 'request.html';
/** A page that Chrome has put to sleep does not answer until somebody looks at it. */
const PATIENCE = 2_000;

const later = <T>(value: T): Promise<T> =>
  new Promise((resolve) => {
    setTimeout(() => {
      resolve(value);
    }, PATIENCE);
  });

export function browserWindows(storage: Pick<WalletStorage, 'recall' | 'remember'>): SiteWindows {
  async function open(): Promise<void> {
    const existing = await storage.recall('window');
    if (existing !== undefined) {
      const options = { focused: true, drawAttention: true };
      const isOpen = await chrome.windows.update(existing, options).then(
        () => true,
        () => false,
      );
      if (isOpen) return;
    }
    const created = await openNear();
    if (created?.id !== undefined) await storage.remember('window', created.id);
  }

  /** Close to the icon of Kiwi. */
  async function openNear(): Promise<chrome.windows.Window | undefined> {
    const options = { url: PAGE, type: 'popup', width: WIDTH, height: HEIGHT } as const;
    const last = await chrome.windows.getLastFocused().catch(() => undefined);
    const { left = 0, top = 0, width = 0 } = last ?? {};
    return chrome.windows
      .create({ ...options, left: Math.max(0, left + width - WIDTH), top: Math.max(0, top) })
      .catch(() => chrome.windows.create(options));
  }

  /** Two websites that ask at the same moment get one window. */
  let last: Promise<void> = Promise.resolve();
  return {
    show() {
      last = last.then(open, open);
      return last;
    },
    async count(requests) {
      await chrome.action.setBadgeBackgroundColor({ color: '#c8f03c' });
      await chrome.action.setBadgeText({ text: requests === 0 ? '' : String(requests) });
    },
    push: ({ tab, document }, message) =>
      Promise.race([
        chrome.tabs.sendMessage(tab, message, { documentId: document }).then(
          (answer) => answer === true,
          () => false,
        ),
        later(false),
      ]),
  };
}
