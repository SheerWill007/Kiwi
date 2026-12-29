// Runs beside every web page that Kiwi may talk to, in a world of its own that the page cannot reach. It passes messages
// between the page and the service worker, and knows nothing about the wallet. Until the page asks for something, it does
// not wake the service worker, so an ordinary website costs nothing and tells Kiwi nothing.

import {
  type Answer,
  CODES,
  FROM_SITE,
  HELLO,
  type PageMessage,
  type SiteEvent,
  type SiteMessage,
  type SitePush,
  type SiteReply,
} from './wire.ts';

const TRIES = 3;
/** Enough for every real request. A page could otherwise fill the memory of the service worker. */
const MAX_REQUEST = 500_000;
/** Enough for a page that loads a lot at once. */
const MAX_OPEN = 100;

interface Open {
  /** The number that the page gave its request. */
  readonly pageId: number;
  readonly method: string;
}

/** The line to the provider in the page. */
let page: MessagePort | undefined;
/** Requests without an answer yet, by our own ID. */
const open = new Map<string, Open>();
/** Those for which somebody has to decide first. */
const undecided = new Set<string>();
/**
 * What the page knows already. It hears only about changes, and never that something else has happened in the wallet.
 * Without having asked, a page knows no account.
 */
const known = new Map<SiteEvent['event'], string>([['accountsChanged', '[]']]);
let hasAsked = false;

const tell = (message: PageMessage) => page?.postMessage(message);

const refuse = (code: number, message: string): Answer => ({ error: { code, message } });

/** Chrome can stop the service worker before it has answered. The same request again does no harm. */
async function askWorker(message: SiteMessage): Promise<SiteReply> {
  for (let tries = 0; tries < TRIES; tries++) {
    try {
      const reply = await chrome.runtime.sendMessage<SiteMessage, SiteReply | undefined>(message);
      if (reply) return reply;
    } catch {
      // Also what happens after an update of Kiwi, because this script then belongs to nobody any more.
    }
  }
  return refuse(CODES.disconnected, 'Kiwi does not answer. Reload the page and try again.');
}

function announce(event: SiteEvent): void {
  const value = JSON.stringify(event.value);
  const before = known.get(event.event);
  known.set(event.event, value);
  // A page that has never asked cannot hear about a change.
  if (before !== undefined && before !== value) tell(event);
}

function settle(id: string, reply: SiteReply): void {
  const request = open.get(id);
  if (!request) return;
  if ('isWaiting' in reply) {
    undecided.add(id);
    return;
  }
  open.delete(id);
  undecided.delete(id);
  // The answer may carry our own ID, which means nothing to the page.
  tell({ ...reply, id: request.pageId });
  if (!('result' in reply)) return;
  const { result } = reply;
  if (request.method === 'eth_accounts') known.set('accountsChanged', JSON.stringify(result));
  if (request.method === 'eth_chainId') known.set('chainChanged', JSON.stringify(result));
  if (request.method === 'eth_requestAccounts') {
    announce({ event: 'accountsChanged', value: result as string[] });
  }
}

/** Whether the user is looking at the page, and has done something in it. The page cannot change what this says. */
const isInUse = (): boolean =>
  navigator.userActivation.hasBeenActive && document.visibilityState === 'visible';

/** Chrome may load a page before the user goes there. Until then, it has nothing to ask. */
const isShown = async (): Promise<void> => {
  if (!(document as Document & { prerendering?: boolean }).prerendering) return;
  await new Promise((resolve) => {
    document.addEventListener('prerenderingchange', resolve, { once: true });
  });
};

async function pass(asked: unknown): Promise<void> {
  const { id: pageId, method, params } = (asked ?? {}) as Record<string, unknown>;
  if (typeof pageId !== 'number' || typeof method !== 'string') return;
  if (open.size >= MAX_OPEN) {
    tell({ id: pageId, ...refuse(CODES.limit, 'Too many requests at once.') });
    return;
  }
  if (JSON.stringify([method, params]).length > MAX_REQUEST) {
    tell({ id: pageId, ...refuse(CODES.invalidParams, 'This request is too large.') });
    return;
  }
  const id = crypto.randomUUID();
  open.set(id, { pageId, method });
  await isShown();
  hasAsked = true;
  const request = { from: FROM_SITE, kind: 'ask', id, method, params, isInUse: isInUse() } as const;
  settle(id, await askWorker(request));
}

window.addEventListener(
  'message',
  function take(event: MessageEvent<unknown>) {
    const [port] = event.ports;
    // Another frame can send messages here as well, and must not speak for this page.
    if (event.source !== window || event.data !== HELLO || !port) return;
    // Other listeners could take the line for themselves. This one is the first, because it was here before the page.
    event.stopImmediatePropagation();
    window.removeEventListener('message', take, true);
    page = port;
    port.onmessage = ({ data }: MessageEvent<unknown>) => void pass(data);
  },
  true,
);

chrome.runtime.onMessage.addListener((push: SitePush, _sender, confirm) => {
  if ('event' in push) announce(push);
  else settle(push.id, push);
  confirm(true);
});

/** An answer can get lost, for example if Chrome stops the service worker at that very moment. */
function remind(): void {
  for (const id of undecided) {
    void askWorker({ from: FROM_SITE, kind: 'remind', id, isInUse: isInUse() }).then((reply) => {
      settle(id, reply);
    });
  }
}
// The user decides in another window. Afterwards, this page gets the focus back.
window.addEventListener('focus', remind);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') remind();
});

window.addEventListener('pagehide', () => {
  if (undecided.size > 0) void askWorker({ from: FROM_SITE, kind: 'leave' });
});

/** A page that comes back from the memory of the browser has missed what happened in the meantime. */
async function catchUp(): Promise<void> {
  const ask = async (method: string) => {
    const id = crypto.randomUUID();
    const request = {
      from: FROM_SITE,
      kind: 'ask',
      id,
      method,
      params: [],
      isInUse: false,
    } as const;
    const reply = await askWorker(request);
    return 'result' in reply ? reply.result : undefined;
  };
  const [accounts, chainId] = await Promise.all([ask('eth_accounts'), ask('eth_chainId')]);
  if (Array.isArray(accounts)) announce({ event: 'accountsChanged', value: accounts as string[] });
  if (typeof chainId === 'string') announce({ event: 'chainChanged', value: chainId });
  remind();
}
window.addEventListener('pageshow', ({ persisted }) => {
  if (persisted && hasAsked) void catchUp();
});
