import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { CODES, HELLO, type SiteMessage, type SitePush, type SiteReply } from '../src/page/wire.ts';

// Both scripts that run inside a web page, connected the way Chrome connects them. sites.e2e.ts does it in Chrome.

interface Provider {
  request(input: unknown): Promise<unknown>;
  on(event: string, listener: (value: unknown) => void): Provider;
  removeListener(event: string, listener: (value: unknown) => void): Provider;
  isConnected(): boolean;
}
interface Detail {
  readonly info: Record<string, string>;
  readonly provider: Provider;
}

const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const accounts = (...value: string[]): SitePush => ({ event: 'accountsChanged', value });
const chain = (value: string): SitePush => ({ event: 'chainChanged', value });

/** What the service worker got, and what it says. A test replaces the answer. */
const sent: SiteMessage[] = [];
let worker: (message: SiteMessage) => SiteReply | undefined | Promise<SiteReply | undefined>;
let push: (message: SitePush) => boolean;
let added: [EventTarget, string, EventListener, boolean | AddEventListenerOptions | undefined][];

const asked = (method: string) =>
  sent.filter((message) => message.kind === 'ask' && message.method === method);
const usual = (message: SiteMessage): SiteReply => {
  if (message.kind !== 'ask') return { result: null };
  const answers: Record<string, unknown> = { eth_chainId: '0x1', eth_accounts: [] };
  return { result: answers[message.method] ?? `answer to ${message.method}` };
};
const settled = async () => {
  for (let turns = 0; turns < 5; turns++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** jsdom does not pass ports on, so this does what a browser does. */
const messageFrom = (source: unknown, data: unknown, ports: MessagePort[] = []) =>
  Object.assign(new Event('message', { cancelable: true }), { source, data, ports });

beforeEach(() => {
  sent.length = 0;
  worker = usual;
  added = [];
  for (const target of [window, document]) {
    const add = target.addEventListener.bind(target) as EventTarget['addEventListener'];
    vi.spyOn(target, 'addEventListener').mockImplementation(
      (type: string, listener: unknown, options?: boolean | AddEventListenerOptions) => {
        added.push([target, type, listener as EventListener, options]);
        add(type, listener as EventListener, options);
      },
    );
  }
  vi.spyOn(window, 'postMessage').mockImplementation(((data: unknown, _: string, ports = []) => {
    window.dispatchEvent(messageFrom(window, data, ports as MessagePort[]));
  }) as typeof window.postMessage);
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage: async (message: SiteMessage) => {
        sent.push(message);
        return worker(message);
      },
      onMessage: {
        addListener: (
          listener: (push: SitePush, sender: unknown, confirm: (ok: boolean) => void) => void,
        ) => {
          push = (message) => {
            let isConfirmed = false;
            listener(message, {}, (ok) => (isConfirmed = ok));
            return isConfirmed;
          };
        },
      },
    },
  });
  vi.stubGlobal('navigator', { userActivation: { hasBeenActive: true } });
});
afterEach(() => {
  for (const [target, type, listener, options] of added) {
    target.removeEventListener(type, listener, options);
  }
  Reflect.deleteProperty(window, 'ethereum');
  Reflect.deleteProperty(document, 'prerendering');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const loadRelay = () => import('../src/page/relay.ts');
/** Loads both scripts like a new page, and returns what the page finds. */
async function loadPage(): Promise<Detail> {
  vi.resetModules();
  const found: Detail[] = [];
  const listen = (event: Event) => found.push((event as CustomEvent<Detail>).detail);
  window.addEventListener('eip6963:announceProvider', listen);
  await loadRelay();
  await import('../src/page/provider.ts');
  const [detail] = found;
  if (!detail) throw new Error('Nobody was announced.');
  return detail;
}
const problemOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => {
      const { name, code, message, data } = error as Record<string, unknown>;
      return { isError: error instanceof Error, name, code, message, data };
    },
  );

describe('the provider', () => {
  test('introduces itself when it arrives, and to everybody who asks later', async () => {
    const detail = await loadPage();
    const later = vi.fn();
    window.addEventListener('eip6963:announceProvider', later);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    expect(later).toHaveBeenCalledOnce();
    expect((later.mock.calls[0]?.[0] as CustomEvent<Detail>).detail).toBe(detail);

    expect(detail.info).toMatchObject({ name: 'Kiwi Wallet', rdns: 'app.vercel.kiwiwallet' });
    expect(detail.info['uuid']).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-/);
    expect(decodeURIComponent(detail.info['icon'] ?? '')).toMatch(/^data:image\/svg\+xml,<svg /);
    expect([detail, detail.info].every((one) => Object.isFrozen(one))).toBe(true);
  });

  test('never claims to be another wallet', async () => {
    const { provider } = await loadPage();
    const claims = Object.keys(provider).filter((name) => name.startsWith('is'));
    expect(claims).toEqual(['isKiwi', 'isConnected']);
  });

  test('is where older websites look, unless another wallet is already there', async () => {
    const { provider } = await loadPage();
    expect(Reflect.get(window, 'ethereum')).toBe(provider);
    const other = { isOther: true };
    Reflect.set(window, 'ethereum', other);
    await loadPage();
    expect(Reflect.get(window, 'ethereum')).toBe(other);
  });

  test('gives every request its own answer', async () => {
    const { provider } = await loadPage();
    const answers = ['one', 'two', 'three'].map((method) => provider.request({ method }));
    expect(await Promise.all(answers)).toEqual([
      'answer to one',
      'answer to two',
      'answer to three',
    ]);
  });

  test('turns a refusal into the error that websites expect', async () => {
    const { provider } = await loadPage();
    worker = () => ({ error: { code: 3, message: 'execution reverted', data: '0x08c379a0' } });
    expect(await problemOf(provider.request({ method: 'eth_call' }))).toEqual({
      isError: true,
      name: 'ProviderRpcError',
      code: 3,
      message: 'execution reverted',
      data: '0x08c379a0',
    });
  });

  test.each<[string, unknown]>([
    ['nothing', undefined],
    ['no method', {}],
    ['an empty method', { method: '' }],
    ['a list as the method', { method: ['eth_accounts'] }],
    ['a number that is no JSON', { method: 'eth_call', params: [1n] }],
  ])('refuses %s before it reaches Kiwi', async (_, input) => {
    const { provider } = await loadPage();
    expect(await problemOf(provider.request(input))).toMatchObject({ code: CODES.invalidParams });
    expect(sent).toEqual([]);
  });

  test('says when it is connected, and when Kiwi is gone', async () => {
    const { provider } = await loadPage();
    const [connected, gone] = [vi.fn(), vi.fn()];
    provider.on('connect', connected).on('disconnect', gone);
    expect(provider.isConnected()).toBe(false);
    await provider.request({ method: 'eth_accounts' });
    await settled();
    expect(connected.mock.calls).toEqual([[{ chainId: '0x1' }]]);
    expect(provider.isConnected()).toBe(true);

    worker = () => Promise.reject(new Error('Extension context invalidated.'));
    const problem = await problemOf(provider.request({ method: 'eth_accounts' }));
    expect(problem).toMatchObject({ code: CODES.disconnected });
    expect(gone).toHaveBeenCalledOnce();
    expect(provider.isConnected()).toBe(false);
  });

  test('tells every listener, even if another one fails, until it no longer wants to know', async () => {
    const { provider } = await loadPage();
    const report = vi.fn();
    vi.stubGlobal('reportError', report);
    const mistake = new Error('a mistake of the website');
    const listener = vi.fn();
    provider.on('accountsChanged', () => {
      throw mistake;
    });
    provider.on('accountsChanged', listener);
    push(accounts(ME));
    await settled();
    expect(listener.mock.calls).toEqual([[[ME]]]);
    expect(report).toHaveBeenCalledWith(mistake);

    provider.removeListener('accountsChanged', listener);
    push(accounts());
    await settled();
    expect(listener).toHaveBeenCalledOnce();
  });
});

describe('the line between the page and Kiwi', () => {
  test('does not wake Kiwi until the page asks something', async () => {
    await loadPage();
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('pagehide'));
    await settled();
    expect(sent).toEqual([]);
  });

  test('cannot be taken by another script, or offered by another frame', async () => {
    vi.resetModules();
    await loadRelay();
    const thief = vi.fn();
    window.addEventListener('message', thief, true);
    const [frame, page] = [new MessageChannel(), new MessageChannel()];
    window.dispatchEvent(messageFrom({ name: 'another frame' }, HELLO, [frame.port2]));
    expect(thief).toHaveBeenCalledOnce();
    window.dispatchEvent(messageFrom(window, HELLO, [page.port2]));
    // Nobody else ever sees this one.
    expect(thief).toHaveBeenCalledOnce();

    frame.port1.postMessage({ id: 1, method: 'from_the_frame', params: [] });
    page.port1.postMessage({ id: 1, method: 'from_the_page', params: [] });
    await settled();
    expect(asked('from_the_frame')).toEqual([]);
    expect(asked('from_the_page')).toHaveLength(1);
    for (const { port1 } of [frame, page]) port1.close();
  });

  test('says whether the user is there', async () => {
    const { provider } = await loadPage();
    await provider.request({ method: 'one' });
    const look = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await provider.request({ method: 'in the background' });
    look.mockRestore();
    vi.stubGlobal('navigator', { userActivation: { hasBeenActive: false } });
    await provider.request({ method: 'never touched' });
    expect(asked('one')).toMatchObject([{ from: 'site', isInUse: true, params: [] }]);
    expect(asked('in the background')).toMatchObject([{ isInUse: false }]);
    expect(asked('never touched')).toMatchObject([{ isInUse: false }]);
  });

  test('asks again with the same ID if Chrome stops Kiwi in the middle', async () => {
    const { provider } = await loadPage();
    let tries = 0;
    worker = () => (++tries < 3 ? Promise.reject(new Error('closed')) : { result: 'at last' });
    expect(await provider.request({ method: 'eth_test' })).toBe('at last');
    const ids = asked('eth_test').map((message) => 'id' in message && message.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
  });

  test('refuses what is far too large, or far too much', async () => {
    const { provider } = await loadPage();
    const huge = provider.request({ method: 'personal_sign', params: ['x'.repeat(600_000)] });
    expect(await problemOf(huge)).toMatchObject({ code: CODES.invalidParams });
    expect(asked('personal_sign')).toEqual([]);

    worker = () => ({ isWaiting: true });
    const all = Array.from({ length: 101 }, () => problemOf(provider.request({ method: 'many' })));
    expect(await Promise.race(all)).toMatchObject({ code: CODES.limit });
    expect(asked('many').length).toBeLessThanOrEqual(100);
  });

  test('waits while Chrome only prepares the page', async () => {
    Object.defineProperty(document, 'prerendering', { value: true, configurable: true });
    const { provider } = await loadPage();
    const answer = provider.request({ method: 'eth_test' });
    await settled();
    expect(sent).toEqual([]);
    document.dispatchEvent(new Event('prerenderingchange'));
    expect(await answer).toBe('answer to eth_test');
  });
});

describe('a request that somebody has to decide', () => {
  const idOf = () => {
    const [request] = asked('eth_requestAccounts');
    return request && 'id' in request ? request.id : '';
  };
  const start = async () => {
    const { provider } = await loadPage();
    worker = (message) =>
      message.kind === 'ask' && message.method === 'eth_requestAccounts'
        ? { isWaiting: true }
        : usual(message);
    const answer = provider.request({ method: 'eth_requestAccounts' });
    await settled();
    return { provider, answer };
  };

  test('gets its answer when the user has decided, and nothing else can answer it', async () => {
    const { answer } = await start();
    // Its own number means nothing to the page, and another ID belongs to another request.
    push({ id: 'unknown', result: ['wrong'] });
    expect(push({ id: idOf(), result: [ME] })).toBe(true);
    push({ id: idOf(), result: ['too late'] });
    expect(await answer).toEqual([ME]);
  });

  test('asks what became of it when the user comes back', async () => {
    const { answer } = await start();
    const waiting = worker;
    worker = (message) => (message.kind === 'remind' ? { result: [ME] } : waiting(message));
    window.dispatchEvent(new Event('focus'));
    expect(await answer).toEqual([ME]);
    window.dispatchEvent(new Event('focus'));
    await settled();
    // Once, because now there is nothing left to ask about.
    const reminders = sent.filter(({ kind }) => kind === 'remind');
    expect(reminders).toEqual([{ from: 'site', kind: 'remind', id: idOf(), isInUse: true }]);
  });

  test('is given up when the page goes away', async () => {
    await start();
    window.dispatchEvent(new Event('pagehide'));
    await settled();
    expect(sent.at(-1)).toEqual({ from: 'site', kind: 'leave' });
  });
});

describe('what a page hears without asking', () => {
  const listen = async () => {
    const { provider } = await loadPage();
    const heard: unknown[] = [];
    for (const event of ['accountsChanged', 'chainChanged']) {
      provider.on(event, (value) => heard.push([event, value]));
    }
    return { provider, heard };
  };

  test('is only what is new for it', async () => {
    const { heard } = await listen();
    push(accounts());
    push(accounts(ME));
    push(accounts(ME));
    push(accounts());
    await settled();
    expect(heard).toEqual([
      ['accountsChanged', [ME]],
      ['accountsChanged', []],
    ]);
  });

  test('is nothing about a network that it has never asked for', async () => {
    const { heard, provider } = await listen();
    push(chain('0x1'));
    push(chain('0x89'));
    await provider.request({ method: 'eth_chainId' });
    push(chain('0x1'));
    push(chain('0xa'));
    await settled();
    // The first one was no change for the page. Then it asked, and heard 0x1.
    expect(heard).toEqual([
      ['chainChanged', '0x89'],
      ['chainChanged', '0xa'],
    ]);
  });

  test('includes the account that it has just been given', async () => {
    const { provider, heard } = await listen();
    worker = () => ({ result: [ME] });
    await provider.request({ method: 'eth_requestAccounts' });
    push(accounts(ME));
    await settled();
    expect(heard).toEqual([['accountsChanged', [ME]]]);
  });

  test('is made up for after the page was asleep', async () => {
    const { provider, heard } = await listen();
    await provider.request({ method: 'eth_accounts' });
    await provider.request({ method: 'eth_chainId' });
    worker = (message) =>
      message.kind === 'ask' && message.method === 'eth_accounts'
        ? { result: [ME] }
        : { result: '0x89' };
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    await settled();
    expect(heard).toEqual([]);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    await settled();
    expect(heard).toEqual([
      ['accountsChanged', [ME]],
      ['chainChanged', '0x89'],
    ]);
  });
});
