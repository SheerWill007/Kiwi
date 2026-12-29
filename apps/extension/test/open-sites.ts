import { createListener } from '../src/background/listener.ts';
import { takeTurns } from '../src/background/requests.ts';
import { createWalletService } from '../src/background/service.ts';
import { createSiteListener } from '../src/background/site-listener.ts';
import type { Answer, SiteEvent, SiteMessage, SiteReply } from '../src/page/wire.ts';
import type { Answer as OwnAnswer, Fields, Reply, RequestName } from '../src/protocol.ts';
import { fakeInternet } from './fake-internet.ts';
import { fakeWindows } from './fake-windows.ts';
import { memoryStorage } from './memory-storage.ts';

const OWN = { id: 'kiwi', origin: 'chrome-extension://kiwi' };
export const PASSWORD = 'a long enough password';
export const PHRASE = `${'test '.repeat(11)}junk`;
/** The first two accounts of that phrase. */
export const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
export const SECOND = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

/** Kiwi's service worker with everything around it in memory, asked by websites and by its own pages. */
export async function openKiwi() {
  const world = memoryStorage();
  const internet = fakeInternet(() => world.clock.now);
  const windows = fakeWindows();

  let listen: ReturnType<typeof createListener>;
  let listenToSites: ReturnType<typeof createSiteListener>;
  let service: ReturnType<typeof createWalletService>;
  let inTurn: ReturnType<typeof takeTurns>;
  /** Everything that a new service worker does. Whatever was only in the memory of the old one is gone. */
  const restart = () => {
    inTurn = takeTurns();
    service = createWalletService({
      storage: world.storage,
      connections: internet.connections,
      windows,
      inTurn,
      now: () => world.clock.now,
    });
    listen = createListener(service, OWN, inTurn);
    listenToSites = createSiteListener(service, OWN.id, inTurn);
    world.watchers.clear();
    world.watchers.add(() => void service.refreshSites());
  };
  restart();

  /** Asks like one of Kiwi's own pages. */
  async function tell<N extends RequestName>(name: N, fields: Fields<N>): Promise<OwnAnswer<N>> {
    const reply = await new Promise<Reply>((resolve) => listen({ name, fields }, OWN, resolve));
    if (!reply.ok) throw Object.assign(new Error(reply.message), { code: reply.code });
    return reply.answer as OwnAnswer<N>;
  }

  /** Lets everything happen that nobody waits for. Encryption takes a moment, even here. */
  async function rest(): Promise<void> {
    for (let turns = 0; turns < 8; turns++) await new Promise((resolve) => setTimeout(resolve, 3));
  }

  let tabs = 0;
  /** Opens a website in a new tab. The messages are what the relay sends. */
  function visit(origin: string) {
    const tab = ++tabs;
    const document = `document-${String(tab)}`;
    const sender = {
      id: OWN.id,
      origin,
      frameId: 0,
      documentId: document,
      tab: { id: tab } as chrome.tabs.Tab,
    };
    const say = (message: SiteMessage, from: object = sender) =>
      new Promise<SiteReply | 'ignored'>((resolve) => {
        if (!listenToSites(message, from, resolve)) resolve('ignored');
      });
    const ask = async (
      method: string,
      params: unknown = [],
      { isInUse = true, id = crypto.randomUUID() } = {},
    ) => {
      const reply = await say({ from: 'site', kind: 'ask', id, method, params, isInUse });
      return { id, reply };
    };
    const told = () => windows.notes.told.get(document) ?? [];
    return {
      tab,
      document,
      sender,
      say,
      ask,
      /** What a request that needs no decision gets at once. */
      get: async (method: string, params?: unknown) => (await ask(method, params)).reply,
      /** What the page got later, for one of its requests. */
      answerTo: (id: string): Answer | undefined => {
        const push = told().find((one) => 'id' in one && one.id === id);
        if (!push || 'event' in push) return undefined;
        return 'result' in push ? { result: push.result } : { error: push.error };
      },
      /** The last thing that the page was told about its accounts or its network. */
      last: (event: SiteEvent['event']) =>
        told().findLast((push): push is SiteEvent => 'event' in push && push.event === event)
          ?.value,
      leave: () => say({ from: 'site', kind: 'leave' }),
    };
  }

  await tell('importPhrase', { phrase: PHRASE, password: PASSWORD });
  internet.chain(1).give(ME, 5n * 10n ** 18n);

  /** Lets a website see an account, as the user would. */
  async function connect(site: ReturnType<typeof visit>, account = ME) {
    const { id } = await site.ask('eth_requestAccounts');
    const request = await tell('getSiteRequest', {});
    await tell('acceptSiteRequest', { id: request?.id ?? '', choice: account });
    await rest();
    return site.answerTo(id);
  }

  /** The browser says that a window was closed. */
  const windowClosed = async (window: number) => {
    await inTurn(() => service.windowClosed(window));
    await rest();
  };

  return { ...world, internet, windows, windowClosed, restart, tell, rest, visit, connect };
}

export type Kiwi = Awaited<ReturnType<typeof openKiwi>>;
export type Visit = ReturnType<Kiwi['visit']>;
