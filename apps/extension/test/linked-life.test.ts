// @vitest-environment node
import { encodeFunctionData, erc20Abi, type Hex, toHex } from 'viem';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { App } from '../../../packages/walletconnect/test/fake-app.ts';
import { linkedLine } from '../src/background/linked-line.ts';
import { CODES } from '../src/page/wire.ts';
import {
  accountsOf,
  ALICE,
  AVALANCHE,
  BASE,
  codeOf,
  DAY,
  ETHER,
  ETHEREUM,
  type LinkedTools,
  MINUTE,
  openLinked,
  POLYGON,
} from './open-linked.ts';
import { type Kiwi, ME, PASSWORD, SECOND } from './open-sites.ts';

vi.mock('../../../packages/wallet-core/src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (await import('./fast-key.ts')).fastKey,
}));

const ROUTER = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';

let kiwi: Kiwi;
let tools: LinkedTools;
beforeEach(async () => {
  tools = await openLinked();
  ({ kiwi } = tools);
});
const waiting = () => tools.waiting();
const accept = (choice?: string) => tools.accept(choice);
const linked = () => tools.linked();
const soon = <T>(promise: Promise<T>) => tools.soon(promise);
const refusal = (code: number) => ({ error: expect.objectContaining({ code }) as unknown });
const methodsTold = (app: App) => app.told.map(({ method }) => method);

/** Notes every signed transaction that reaches a network. */
function watch(chainId: number): Hex[] {
  const { answers } = kiwi.internet.chain(chainId);
  const send = answers['eth_sendRawTransaction'] as (params: [Hex]) => Promise<Hex>;
  const sent: Hex[] = [];
  answers['eth_sendRawTransaction'] = (params: [Hex]) => {
    sent.push(params[0]);
    return send(params);
  };
  return sent;
}

/** The name with which somebody has called the relay. */
const nameIn = (proof: string | null) =>
  (JSON.parse(Buffer.from(proof?.split('.')[1] ?? '', 'base64url').toString()) as { iss: string })
    .iss;

describe('what an app may use', () => {
  let app: App;
  beforeEach(async () => {
    await kiwi.tell('addAccount', {});
    app = await kiwi.link();
  });
  const topicOf = async () => (await linked())[0]?.topic ?? '';

  test('can be another account, and the app hears about that', async () => {
    const waitingForMe = app.request('personal_sign', ['0x01', ME]);
    await kiwi.rest();
    await kiwi.tell('setLinkedAppAccount', { topic: await topicOf(), address: SECOND });
    await kiwi.rest();
    expect(accountsOf(app)).toEqual([1, 10, 8453].map((id) => `eip155:${String(id)}:${SECOND}`));
    expect(app.told.at(-1)).toEqual({
      method: 'wc_sessionEvent',
      params: { event: { name: 'accountsChanged', data: [SECOND] }, chainId: 'eip155:1' },
    });
    expect(await waitingForMe).toEqual(refusal(CODES.unauthorized));
    expect(await app.request('personal_sign', ['0x01', ME])).toEqual(refusal(CODES.unauthorized));
    // Once is enough.
    const { length } = app.told;
    await kiwi.tell('selectNetwork', { chainId: POLYGON });
    await kiwi.rest();
    expect(app.told).toHaveLength(length);
  });

  test('is only ever an account of this wallet', async () => {
    const topic = await topicOf();
    const wrong = [
      { topic, address: ALICE },
      { topic: 'a'.repeat(64), address: ME },
      { topic: '__proto__', address: ME },
    ];
    for (const fields of wrong) {
      expect(await codeOf(kiwi.tell('setLinkedAppAccount', fields))).toBe('bad-request');
    }
  });

  test('can be one more network, if the user says yes', async () => {
    const there = await app.request('wallet_switchEthereumChain', [{ chainId: '0xa' }]);
    expect(there).toEqual({ result: null });
    expect(kiwi.windows.notes.shown).toBe(1);

    const answer = app.request('wallet_switchEthereumChain', [{ chainId: '0x89' }]);
    await kiwi.rest();
    expect(await waiting()).toMatchObject({
      wish: { kind: 'switch-network', to: { chainId: POLYGON, name: 'Polygon' } },
    });
    await accept();
    expect(await answer).toEqual({ result: null });
    // The app knew about the network before it got its answer.
    expect(app.told.at(-1)?.method).toBe('wc_sessionUpdate');
    expect(accountsOf(app)).toContain(`eip155:137:${ME}`);
    expect((await linked())[0]?.networks).toContain('Polygon');
    // Neither the wallet nor anybody else has moved.
    expect(await kiwi.tell('getState', {})).toMatchObject({ network: ETHEREUM });
    const signing = app.request('personal_sign', ['0x01', ME], { chain: 'eip155:137' });
    await kiwi.rest();
    await accept();
    expect(await signing).toMatchObject({ result: expect.any(String) as unknown });
  });

  test('can be a network that is new to Kiwi', async () => {
    kiwi.internet.add('https://avalanche.example/', AVALANCHE);
    const network = {
      chainId: '0xa86a',
      chainName: 'Avalanche',
      nativeCurrency: { name: 'AVAX', symbol: 'AVAX', decimals: 18 },
      rpcUrls: ['https://avalanche.example/'],
    };
    const unknown = await app.request('wallet_switchEthereumChain', [{ chainId: '0xa86a' }]);
    expect(unknown).toEqual(refusal(CODES.unknownNetwork));
    const answer = app.request('wallet_addEthereumChain', [network]);
    await kiwi.rest();
    expect(await waiting()).toMatchObject({ wish: { kind: 'add-network' } });
    await accept();
    expect(await answer).toEqual({ result: null });
    expect(accountsOf(app)).toContain(`eip155:43114:${ME}`);

    // If the user removes it, the app may no longer use it either.
    await kiwi.tell('removeNetwork', { chainId: AVALANCHE });
    await kiwi.rest();
    expect(accountsOf(app)).not.toContain(`eip155:43114:${ME}`);
    const gone = await app.request('personal_sign', ['0x01', ME], { chain: 'eip155:43114' });
    expect(gone).toEqual(refusal(CODES.unauthorized));
  });

  test('ends if there is none of its networks left', async () => {
    kiwi.internet.add('https://avalanche.example/', AVALANCHE);
    await kiwi.tell('addNetwork', {
      chainId: AVALANCHE,
      name: 'Avalanche',
      symbol: 'AVAX',
      server: 'https://avalanche.example/',
    });
    const only = { eip155: { chains: ['eip155:43114'], methods: ['personal_sign'] } };
    const other = await kiwi.link({ optional: only });
    expect(accountsOf(other)).toEqual([`eip155:43114:${ME}`]);
    await kiwi.tell('removeNetwork', { chainId: AVALANCHE });
    await kiwi.rest();
    expect(await linked()).toHaveLength(1);
    expect(methodsTold(other).at(-1)).toBe('wc_sessionDelete');
  });

  test('is nothing any more after the user has disconnected it', async () => {
    const asking = app.request('personal_sign', ['0x01', ME]);
    await kiwi.rest();
    const topic = await topicOf();
    await kiwi.tell('unlinkApp', { topic });
    await kiwi.rest();
    expect(await linked()).toEqual([]);
    expect(await waiting()).toBeNull();
    expect(app.allowed).toBeUndefined();
    expect(methodsTold(app).at(-1)).toBe('wc_sessionDelete');
    expect(await soon(asking)).toBe('nothing yet');
    expect(kiwi.walletConnect.notes.isWatched).toBe(false);
    // Kiwi has hung up, and the relay forgets this wallet.
    expect(kiwi.walletConnect.relay.listeners(topic)).toBe(1);
    expect(kiwi.walletConnect.relay.present).toBe(1);
    const visits = kiwi.walletConnect.relay.visits.length;
    await kiwi.link();
    const names = kiwi.walletConnect.relay.visits
      .slice(visits)
      .concat(kiwi.walletConnect.relay.visits.slice(0, visits))
      .map(({ searchParams }) => nameIn(searchParams.get('auth')));
    expect(new Set(names).size).toBe(names.length);
  });

  test('ends when the app leaves', async () => {
    const asking = app.request('personal_sign', ['0x01', ME]);
    await kiwi.rest();
    expect(await app.leave()).toEqual({ result: true });
    await kiwi.rest();
    expect(await linked()).toEqual([]);
    expect(await waiting()).toBeNull();
    expect(kiwi.windows.notes.waiting).toBe(0);
    expect(await soon(asking)).toBe('nothing yet');
  });

  test('ends if the app does not accept what it got', async () => {
    const picky = await kiwi.app();
    picky.onTold(() => ({ error: { code: 1, message: 'Non conforming namespaces.' } }));
    await kiwi.tell('linkApp', { link: picky.link });
    await accept(ME);
    await kiwi.rest();
    expect((await linked()).map(({ name }) => name)).toHaveLength(1);
    // Refusing a later message changes nothing.
    app.onTold(() => ({ error: { code: 1, message: 'No.' } }));
    await kiwi.tell('setLinkedAppAccount', { topic: await topicOf(), address: SECOND });
    await kiwi.rest();
    expect(await linked()).toHaveLength(1);
  });

  test('ends after a week without a yes, and lasts longer with one', async () => {
    const pass = (time: number) => {
      kiwi.clock.now += time;
      // Somebody uses Kiwi all the time, so that it does not lock itself.
      const { session } = kiwi.memory;
      if (session) kiwi.memory.session = { ...session, lockAt: kiwi.clock.now + 15 * MINUTE };
    };
    pass(6 * DAY);
    const answer = app.request('personal_sign', ['0x01', ME]);
    await kiwi.rest();
    await accept();
    await answer;
    expect(app.told.at(-1)).toEqual({
      method: 'wc_sessionExtend',
      params: { expiry: (kiwi.clock.now + 7 * DAY) / 1000 },
    });
    pass(6 * DAY);
    expect(await linked()).toHaveLength(1);
    pass(DAY);
    await kiwi.tell('selectNetwork', { chainId: POLYGON });
    await kiwi.rest();
    expect(await linked()).toEqual([]);
    expect(kiwi.walletConnect.relay.present).toBe(1);
  });
});

describe('while the wallet is locked', () => {
  test('nobody is on the line, and questions wait until it is open again', async () => {
    const app = await kiwi.link();
    await kiwi.tell('lock', {});
    await kiwi.rest();
    // Only the app itself is still there.
    expect(kiwi.walletConnect.relay.present).toBe(1);
    expect(kiwi.walletConnect.notes.isWatched).toBe(false);
    const answer = app.request('personal_sign', [toHex('Later'), ME]);
    await kiwi.rest();
    expect(kiwi.windows.notes).toMatchObject({ shown: 1, waiting: 0 });

    await kiwi.tell('unlock', { password: PASSWORD });
    await kiwi.rest();
    expect(kiwi.windows.notes).toMatchObject({ shown: 2, waiting: 1 });
    await accept();
    expect(await answer).toMatchObject({ result: expect.any(String) as unknown });
  });

  test('a question from before stays, without saying whose it is', async () => {
    const app = await kiwi.link();
    void app.request('personal_sign', [toHex('Earlier'), ME]);
    await kiwi.rest();
    await kiwi.tell('lock', {});
    await kiwi.rest();
    expect(await kiwi.tell('getState', {})).toEqual({
      status: 'locked',
      waiting: { kind: 'app', name: '', origin: null },
      canLink: true,
    });
    await kiwi.tell('unlock', { password: PASSWORD });
    expect(await waiting()).toMatchObject({ wish: { text: 'Earlier' } });
  });

  test('a new device starts without the connections of the old one', async () => {
    await kiwi.link();
    const backup = await kiwi.tell('getBackupFile', {});
    expect(backup).not.toContain('swap.example');
    await kiwi.tell('eraseWallet', {});
    await kiwi.tell('restoreBackup', { backup, password: PASSWORD });
    await kiwi.rest();
    expect(await linked()).toEqual([]);
    expect(kiwi.walletConnect.relay.present).toBe(1);
  });
});

describe('if the browser or the network lets Kiwi down', () => {
  /** A new service worker, and what it does first. */
  const restart = async () => {
    kiwi.restart();
    for (const watcher of kiwi.watchers) watcher();
    await kiwi.rest();
  };

  test('a question survives a new service worker, and so does its answer', async () => {
    const app = await kiwi.link();
    const answer = app.request('personal_sign', [toHex('Hi'), ME]);
    await kiwi.rest();
    await restart();
    expect(kiwi.memory.requests).toHaveLength(1);
    // The relay does not take anything just now.
    kiwi.walletConnect.relay.isSilent = true;
    void waiting().then((request) =>
      kiwi.tell('acceptSiteRequest', { id: request?.id ?? '', choice: '' }),
    );
    await kiwi.rest();
    expect(await soon(answer)).toBe('nothing yet');
    kiwi.walletConnect.relay.isSilent = false;
    await restart();
    expect(await answer).toMatchObject({ result: expect.any(String) as unknown });
    await kiwi.rest();
    expect(kiwi.memory.requests).toEqual([]);
  });

  test('a yes to a new app survives as well', async () => {
    const app = await kiwi.app();
    await kiwi.tell('linkApp', { link: app.link });
    const request = await waiting();
    kiwi.walletConnect.relay.isSilent = true;
    void kiwi.tell('acceptSiteRequest', { id: request?.id ?? '', choice: ME });
    await kiwi.rest();
    expect(await linked()).toMatchObject([{ isReached: false }]);
    kiwi.walletConnect.relay.isSilent = false;
    await restart();
    expect(await app.connected).toMatchObject({ result: expect.any(Object) as unknown });
    await kiwi.rest();
    expect(accountsOf(app)).toHaveLength(3);
    expect(await linked()).toMatchObject([{ isReached: true }]);
  });

  test('an app that never heard of a yes is forgotten', async () => {
    const app = await kiwi.app();
    await kiwi.tell('linkApp', { link: app.link });
    const request = await waiting();
    kiwi.walletConnect.relay.isClosed = true;
    kiwi.walletConnect.drop();
    await kiwi.rest();
    await kiwi.tell('acceptSiteRequest', { id: request?.id ?? '', choice: ME });
    expect(kiwi.walletConnect.notes.isWatched).toBe(true);
    expect(await linked()).toMatchObject([{ isReached: false }]);
    kiwi.clock.now += 6 * MINUTE;
    await restart();
    expect(await linked()).toEqual([]);
  });

  test('a goodbye is said as soon as that is possible', async () => {
    const app = await kiwi.link();
    kiwi.walletConnect.relay.isClosed = true;
    kiwi.walletConnect.drop();
    await kiwi.rest();
    const [{ topic } = { topic: '' }] = await linked();
    await kiwi.tell('unlinkApp', { topic });
    await kiwi.rest();
    expect(await linked()).toEqual([]);
    expect(app.allowed).toBeDefined();
    kiwi.walletConnect.relay.isClosed = false;
    // Until then, whatever the app asks is not heard.
    void app.request('personal_sign', ['0x01', ME]);
    await restart();
    expect(app.allowed).toBeUndefined();
    expect(await waiting()).toBeNull();
    expect(kiwi.windows.notes.shown).toBe(1);
  });

  test('a goodbye that nobody can hear is given up after a day', async () => {
    await kiwi.link();
    const { relay, notes } = kiwi.walletConnect;
    relay.isClosed = true;
    kiwi.walletConnect.drop();
    const [{ topic } = { topic: '' }] = await linked();
    await kiwi.tell('unlinkApp', { topic });
    await kiwi.rest();
    expect(notes.isWatched).toBe(true);
    kiwi.clock.now += DAY;
    await kiwi.tell('unlock', { password: PASSWORD });
    const visits = relay.visits.length;
    await restart();
    expect(notes.isWatched).toBe(false);
    expect(relay.visits).toHaveLength(visits);
  });

  test('nobody can link two names of this wallet, because each has a connection of its own', async () => {
    const opened: string[] = [];
    const closed: string[] = [];
    const line = linkedLine({
      open: ({ seed }) => {
        opened.push(seed);
        return Promise.resolve({
          subscribe: () => Promise.resolve(),
          unsubscribe: () => Promise.resolve(),
          publish: () => Promise.resolve(),
          close: () => void closed.push(seed),
        });
      },
      onMessage: () => Promise.resolve(),
    });
    await line.listen({ seed: 'one', topics: ['a'] });
    await line.listen({ seed: 'one', topics: ['a', 'b'] });
    expect([opened, closed]).toEqual([['one'], []]);
    await line.listen({ seed: 'other', topics: ['a'] });
    expect([opened, closed]).toEqual([['one', 'other'], ['one']]);
  });

  test('a lost connection comes back by itself', async () => {
    const app = await kiwi.link();
    expect(kiwi.walletConnect.notes.isWatched).toBe(true);
    kiwi.walletConnect.drop();
    await kiwi.rest();
    const answer = app.request('personal_sign', ['0x01', ME]);
    // The alarm goes off.
    for (const watcher of kiwi.watchers) watcher();
    await kiwi.rest();
    await accept();
    expect(await answer).toMatchObject({ result: expect.any(String) as unknown });
  });

  test('a transaction is sent once, whenever Kiwi is stopped', async () => {
    const app = await kiwi.link();
    const sent = watch(ETHEREUM);
    const call = { from: ME, to: ALICE, value: toHex(ETHER) };
    const answer = app.request('eth_sendTransaction', [call]);
    await kiwi.rest();
    const { id = '' } = (await waiting()) ?? {};
    const review = await kiwi.tell('examineSiteRequest', { id });
    void kiwi.tell('acceptSiteRequest', { id, choice: review.id }).catch(() => undefined);
    await vi.waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    await restart();
    // The window is still there, and asks once more.
    await kiwi.tell('acceptSiteRequest', { id, choice: review.id });
    await kiwi.rest();
    expect(await answer).toMatchObject({ result: expect.any(String) as unknown });
    expect(new Set(sent).size).toBe(1);
  });
});

describe('what others get to know', () => {
  test('the relay sees neither accounts nor names nor questions', async () => {
    const app = await kiwi.link({ name: 'Secret name', url: 'https://secret.example' });
    const approve = encodeFunctionData({
      abi: erc20Abi,
      functionName: 'approve',
      args: [ROUTER, 5n],
    });
    const answer = app.request('eth_sendTransaction', [{ from: ME, to: USDC, data: approve }]);
    await kiwi.rest();
    const { id = '' } = (await waiting()) ?? {};
    const review = await kiwi.tell('examineSiteRequest', { id });
    await kiwi.tell('acceptSiteRequest', { id, choice: review.id });
    const { result } = (await answer) as { result: string };
    const { relay } = kiwi.walletConnect;
    const seen = JSON.stringify([relay.published, relay.visits.map(String)]).toLowerCase();
    for (const secret of [
      ME,
      USDC,
      ROUTER,
      result,
      'secret',
      'eth_sendtransaction',
      'kiwi wallet',
    ]) {
      expect(seen.includes(secret.toLowerCase().replace(/^0x/, '')), secret).toBe(false);
    }
    // Not even which contracts are used. Other wallets tell the relay about that in an extra field.
    for (const message of relay.published) {
      const fields = ['attestation', 'message', 'tag', 'topic', 'ttl'];
      expect(Object.keys(message).filter((name) => !fields.includes(name))).toEqual([]);
    }
  });

  test('nothing about apps is written down without encryption', async () => {
    await kiwi.link({ name: 'Secret name', url: 'https://secret.example' });
    expect(JSON.stringify(kiwi.disk)).not.toMatch(/secret/i);
  });

  test('without an app, Kiwi never calls WalletConnect', async () => {
    for (const network of [POLYGON, BASE]) await kiwi.tell('selectNetwork', { chainId: network });
    await kiwi.tell('lock', {});
    await kiwi.tell('unlock', { password: PASSWORD });
    await kiwi.rest();
    expect(kiwi.walletConnect.relay.visits).toEqual([]);
    expect(kiwi.walletConnect.notes).toEqual({ isWatched: false, keys: 0 });
  });
});
