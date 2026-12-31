// @vitest-environment node
import { toHex } from 'viem';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { channelOf } from '@kiwi-wallet/walletconnect';

import { type App, USUAL } from '../../../packages/walletconnect/test/fake-app.ts';
import { fakeHints } from '../../../packages/walletconnect/test/fake-hints.ts';
import { changePart } from '../src/background/settings.ts';
import { CODES } from '../src/page/wire.ts';
import {
  accountsOf,
  AVALANCHE,
  BASE,
  codeOf,
  DAY,
  ETHEREUM,
  type LinkedTools,
  MINUTE,
  openLinked,
  OPTIMISM,
} from './open-linked.ts';
import { type Kiwi, ME, openKiwi, SECOND } from './open-sites.ts';

vi.mock('../../../packages/wallet-core/src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (await import('./fast-key.ts')).fastKey,
}));

let kiwi: Kiwi;
let tools: LinkedTools;
beforeEach(async () => {
  tools = await openLinked();
  ({ kiwi } = tools);
});
const waiting = () => tools.waiting();
const accept = (choice?: string) => tools.accept(choice);
const reject = (isIgnored?: boolean) => tools.reject(isIgnored);
const linked = () => tools.linked();
const refusal = (code: number) => ({ error: expect.objectContaining({ code }) as unknown });
/** Everything that Kiwi itself has sent, by its number in the protocol. */
const tagsOf = (app: App) =>
  kiwi.walletConnect.relay.published
    .filter(({ topic }) => topic === app.pairing.topic || topic === app.session?.topic)
    .map(({ tag }) => tag)
    .filter((tag) => ![1100, 1103].includes(tag));

describe('an app that the user wants to connect', () => {
  test('asks in the same window as websites, and hears nothing before the user decides', async () => {
    await kiwi.tell('addAccount', {});
    const app = await kiwi.app({ name: 'Swap', url: 'https://swap.example/app' });
    expect(kiwi.walletConnect.relay.visits).toHaveLength(1);
    expect(await kiwi.tell('linkApp', { link: ` ${app.link}\n` })).toBeNull();
    await kiwi.rest();
    expect(kiwi.windows.notes).toMatchObject({ shown: 1, waiting: 1 });
    expect(await waiting()).toEqual({
      id: expect.any(String) as unknown,
      asker: { kind: 'app', name: 'Swap', origin: 'https://swap.example' },
      account: SECOND,
      network: { chainId: ETHEREUM, name: 'Ethereum' },
      cautions: [],
      wish: {
        kind: 'link',
        networks: ['Ethereum', 'Optimism', 'Base'],
        missing: [],
        cautions: [],
      },
      more: 0,
      isInsistent: false,
    });
    expect(tagsOf(app)).toEqual([]);
    expect(await linked()).toEqual([]);

    await accept(ME);
    expect(await app.connected).toMatchObject({ result: { relay: { protocol: 'irn' } } });
    const chains = [ETHEREUM, OPTIMISM, BASE].map((chainId) => `eip155:${String(chainId)}`);
    expect(app.allowed).toMatchObject({
      controller: { metadata: { name: 'Kiwi Wallet', icons: [] } },
      namespaces: { eip155: { chains, accounts: chains.map((chain) => `${chain}:${ME}`) } },
      expiry: (kiwi.clock.now + 7 * DAY) / 1000,
    });
    // The new line first, then the word that it is there, so that the app finds everything in place.
    expect(tagsOf(app)).toEqual([1102, 1101]);
    expect(await waiting()).toBeNull();
    expect(kiwi.memory.requests).toEqual([]);
    expect(kiwi.memory.links).toEqual([]);
    expect(await linked()).toEqual([
      {
        topic: app.session?.topic,
        name: 'Swap',
        origin: 'https://swap.example',
        account: ME,
        networks: ['Ethereum', 'Optimism', 'Base'],
        connectedAt: kiwi.clock.now,
        expiresAt: kiwi.clock.now + 7 * DAY,
        isReached: true,
      },
    ]);
  });

  test('gets only what Kiwi does, whatever it believes to need', async () => {
    const required = {
      eip155: {
        chains: ['eip155:137'],
        methods: ['eth_sign', 'eth_signTransaction', 'personal_sign'],
        events: ['connect'],
      },
    };
    const app = await kiwi.link({ required, optional: {} });
    const { methods, events, chains } = app.allowed?.namespaces['eip155'] ?? {};
    expect(chains).toEqual(['eip155:137']);
    // An app like this ends the connection if its own list is not repeated.
    expect(methods).toEqual([
      'eth_sendTransaction',
      'eth_signTypedData_v4',
      'personal_sign',
      'wallet_addEthereumChain',
      'wallet_switchEthereumChain',
      'eth_sign',
      'eth_signTransaction',
    ]);
    expect(events).toEqual(['accountsChanged', 'chainChanged', 'connect']);
    const chain = 'eip155:137';
    for (const method of ['eth_sign', 'eth_signTransaction', 'eth_accounts', 'wallet_sendCalls']) {
      const answer = await app.request(method, [ME, '0x00'], { chain });
      expect(answer, method).toEqual(refusal(CODES.unsupported));
    }
    expect(kiwi.windows.notes.shown).toBe(1);
  });

  test('is turned away if the user says no, or closes the window', async () => {
    const first = await kiwi.app();
    await kiwi.tell('linkApp', { link: first.link });
    await reject();
    expect(await first.connected).toEqual(refusal(5000));
    expect(tagsOf(first)).toEqual([1120]);

    const second = await kiwi.app();
    await kiwi.tell('linkApp', { link: second.link });
    await kiwi.storage.remember('window', 5);
    await kiwi.windowClosed(5);
    await kiwi.rest();
    expect(await second.connected).toEqual(refusal(5000));
    expect(await linked()).toEqual([]);
    // Nobody is left to talk to.
    expect(kiwi.walletConnect.relay.listeners(second.pairing.topic)).toBe(1);
  });

  test('cannot be connected if it needs a network that Kiwi does not have', async () => {
    const required = { eip155: { chains: ['eip155:1', 'eip155:43114'] } };
    const app = await kiwi.app({ required });
    await kiwi.tell('linkApp', { link: app.link });
    const request = await waiting();
    expect(request?.wish).toMatchObject({ missing: ['eip155:43114'] });
    const yes = { id: request?.id ?? '', choice: ME };
    expect(await codeOf(kiwi.tell('acceptSiteRequest', yes))).toBe('bad-request');
    expect(await linked()).toEqual([]);
    await reject();

    // It works as soon as the user has added it.
    const server = 'https://avalanche.example/';
    await kiwi.tell('addNetwork', {
      chainId: AVALANCHE,
      name: 'Avalanche',
      symbol: 'AVAX',
      server,
    });
    const again = await kiwi.link({ required });
    expect(accountsOf(again)).toContain(`eip155:43114:${ME}`);
  });

  test.each<[string, Parameters<Kiwi['app']>[0], object]>([
    [
      'only knows other kinds of networks',
      { optional: { solana: { chains: ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'] } } },
      { networks: [], missing: ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'] },
    ],
    ['names no network at all', { optional: {} }, { networks: ['Ethereum'], missing: [] }],
    [
      'also knows other kinds of networks',
      { optional: { ...USUAL, solana: { chains: ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'] } } },
      { networks: ['Ethereum', 'Optimism', 'Base'], missing: [] },
    ],
  ])('is described as it is if it %s', async (_, options, expected) => {
    const app = await kiwi.app(options);
    await kiwi.tell('linkApp', { link: app.link });
    expect((await waiting())?.wish).toMatchObject(expected);
  });

  test.each<[string, Parameters<Kiwi['app']>[0], object]>([
    ['no name', { name: '' }, { name: '', origin: 'https://swap.example' }],
    ['no website', { url: 'swap' }, { name: 'Swap', origin: null }],
    ['an app of a phone', { url: 'swap://open' }, { name: 'Swap', origin: null }],
    ['code instead of a website', { url: 'javascript:alert(1)' }, { name: 'Swap', origin: null }],
    [
      'an endless name with odd characters',
      { name: `Swap\u202e\n\n${'x'.repeat(200)}` },
      {
        name: expect.stringMatching(/^Swap x{50,60}…?$/) as unknown,
        origin: 'https://swap.example',
      },
    ],
  ])('may have %s', async (_, options, expected) => {
    const app = await kiwi.app(options);
    await kiwi.tell('linkApp', { link: app.link });
    expect((await waiting())?.asker).toEqual({ kind: 'app', ...expected });
  });

  test('is warned about if its name can imitate another one', async () => {
    const app = await kiwi.app({ url: 'https://xn--pple-43d.example' });
    await kiwi.tell('linkApp', { link: app.link });
    expect((await waiting())?.wish).toMatchObject({
      cautions: [{ kind: 'foreign-letters', isDangerous: false }],
    });
  });

  test('has to ask in time', async () => {
    const app = await kiwi.app();
    await kiwi.tell('linkApp', { link: app.link });
    await kiwi.tell('touch', {});
    kiwi.clock.now += 5 * MINUTE;
    expect(await waiting()).toBeNull();
    // Nobody waits any more, so nobody hears about it.
    expect(tagsOf(app)).toEqual([]);
    expect(await codeOf(kiwi.tell('linkApp', { link: app.link }))).toBe('app-link-old');
  });

  test('cannot wait longer than its link is good for, because nobody could answer it then', async () => {
    const app = await kiwi.app({ patience: DAY });
    await kiwi.tell('linkApp', { link: app.link });
    await kiwi.tell('touch', {});
    expect((await waiting())?.wish.kind).toBe('link');
    kiwi.clock.now += 5 * MINUTE;
    expect(await waiting()).toBeNull();
  });

  test('is one too many if there are thirty already', async () => {
    const app = await kiwi.link();
    const { sessionKey = '' } = kiwi.memory.session ?? {};
    const wallet = { vault: kiwi.disk.vault ?? '', sessionKey };
    const { vault } = await changePart(wallet, 'linked', ({ apps, ...rest }) => {
      const [one] = Object.values(apps);
      if (!one) throw new Error('Nothing is connected.');
      const topics = Array.from({ length: 30 }, (_, at) => String(at).padStart(64, '0'));
      return { ...rest, apps: Object.fromEntries(topics.map((topic) => [topic, one])) };
    });
    kiwi.disk.vault = vault;
    expect(await linked()).toHaveLength(30);
    const next = await kiwi.app();
    expect(await codeOf(kiwi.tell('linkApp', { link: next.link }))).toBe('bad-request');
    expect(app.allowed).toBeDefined();
  });

  test('gets one question on its line, and no second one behind it', async () => {
    const app = await kiwi.app({ name: 'First' });
    await kiwi.tell('linkApp', { link: app.link });
    // Whoever sees the link knows the key of the line, too.
    const answer = await app.sayFirst('wc_sessionPropose', {
      proposer: {
        publicKey: 'a'.repeat(64),
        metadata: { name: 'Second', url: 'https://b.example' },
      },
      optionalNamespaces: USUAL,
    });
    expect(answer).toEqual(refusal(CODES.busy));
    expect(await waiting()).toMatchObject({ asker: { name: 'First' }, more: 0 });
  });

  test('is refused by itself if nobody could understand it', async () => {
    const app = await kiwi.app({ optional: { eip155: { chains: ['1'] } } });
    expect(await codeOf(kiwi.tell('linkApp', { link: app.link }))).toBe('expired');
    expect(await app.connected).toEqual(refusal(CODES.invalidParams));
    expect(tagsOf(app)).toEqual([1121]);
    expect(kiwi.windows.notes.shown).toBe(0);
  });
});

describe('a link', () => {
  test.each([
    ['', 'app-link'],
    ['https://swap.example', 'app-link'],
    ['wc:8a5e5bdc-a0e4@1?bridge=https%3A%2F%2Fbridge.example&key=00', 'app-link-old'],
  ])('that is no good is refused without asking anybody: %s', async (link, code) => {
    expect(await codeOf(kiwi.tell('linkApp', { link }))).toBe(code);
    expect(kiwi.walletConnect.relay.visits).toEqual([]);
  });

  test('leads nowhere if the app is gone', async () => {
    const { key, topic } = channelOf('7'.repeat(64));
    const link = `wc:${topic}@2?relay-protocol=irn&symKey=${key}`;
    const pause = setTimeout;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const following = codeOf(kiwi.tell('linkApp', { link }));
      // Encryption takes a moment, and does not care about this clock.
      for (let second = 0; second < 30; second++) {
        await new Promise((resolve) => pause(resolve, 2));
        await vi.advanceTimersByTimeAsync(1000);
      }
      expect(await following).toBe('expired');
      expect(kiwi.memory.links).toEqual([]);
      // Kiwi does not stay on the line for somebody who never comes.
      expect(kiwi.walletConnect.relay.present).toBe(0);
      expect(kiwi.walletConnect.relay.listeners(topic)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test('says so if WalletConnect cannot be reached', async () => {
    const app = await kiwi.app();
    kiwi.walletConnect.relay.isClosed = true;
    expect(await codeOf(kiwi.tell('linkApp', { link: app.link }))).toBe('app-relay');
    expect(kiwi.memory.links).toEqual([]);
  });

  test('can only be followed while the wallet is open', async () => {
    const app = await kiwi.app();
    await kiwi.tell('lock', {});
    expect(await codeOf(kiwi.tell('linkApp', { link: app.link }))).toBe('locked');
  });

  test('does nothing in a copy of Kiwi that was built without WalletConnect', async () => {
    const plain = await openKiwi();
    const app = await plain.app();
    expect(await plain.tell('getState', {})).toMatchObject({ canLink: false });
    expect(await codeOf(plain.tell('linkApp', { link: app.link }))).toBe('bad-request');
    expect(plain.walletConnect.relay.present).toBe(1);
    expect(await kiwi.tell('getState', {})).toMatchObject({ canLink: true });
  });
});

describe('what WalletConnect knows about an app', () => {
  const { attest } = {
    attest:
      (claims: object) =>
      ({ message }: { message: string }) =>
        kiwi.walletConnect.hints.about(message, claims),
  };
  const cautionsFor = async (claims: object, url = 'https://swap.example') => {
    kiwi.walletConnect.relay.attest = attest(claims);
    const app = await kiwi.app({ url });
    await kiwi.tell('linkApp', { link: app.link });
    return (await waiting())?.cautions;
  };

  test.each<[string, object, string, object[]]>([
    ['the same website', { origin: 'https://swap.example' }, 'https://swap.example', []],
    [
      'a part of the same website',
      { origin: 'https://app.swap.example' },
      'https://swap.example',
      [],
    ],
    [
      'the main address of it',
      { origin: 'https://swap.example' },
      'https://www.swap.example/x',
      [],
    ],
    [
      'another website',
      { origin: 'https://evil.example:8443' },
      'https://swap.example',
      [{ kind: 'seen-elsewhere', isDangerous: true, of: 'evil.example:8443' }],
    ],
    [
      'one that only looks similar',
      { origin: 'https://notswap.example' },
      'https://swap.example',
      [{ kind: 'seen-elsewhere', isDangerous: true, of: 'notswap.example' }],
    ],
    [
      'one that the app has made longer',
      { origin: 'https://swap.example' },
      'https://notswap.example',
      [{ kind: 'seen-elsewhere', isDangerous: true, of: 'swap.example' }],
    ],
    [
      'one that others have reported',
      { isScam: true },
      'https://swap.example',
      [{ kind: 'reported', isDangerous: true }],
    ],
    [
      'an app that names no website',
      {},
      'swap',
      [{ kind: 'seen-elsewhere', isDangerous: true, of: 'swap.example' }],
    ],
  ])('is a warning if there is a reason for one: %s', async (_, claims, url, cautions) => {
    expect(await cautionsFor(claims, url)).toEqual(cautions);
  });

  test('is never praise', async () => {
    expect(await cautionsFor({ isVerified: true })).toEqual([]);
    // The same as for an app that nobody knows.
    expect((await waiting())?.asker).toEqual({
      kind: 'app',
      name: 'Swap',
      origin: 'https://swap.example',
    });
  });

  test('counts for later questions, too', async () => {
    const app = await kiwi.link();
    kiwi.walletConnect.relay.attest = attest({ isScam: true });
    void app.request('personal_sign', [toHex('Hi'), ME]);
    await kiwi.rest();
    expect(await waiting()).toMatchObject({
      cautions: [{ kind: 'reported', isDangerous: true }],
      wish: { cautions: [] },
    });
  });

  test('is ignored if somebody else says it, and Kiwi does not ask for the key all the time', async () => {
    const { hints, notes, relay } = kiwi.walletConnect;
    const forged = fakeHints(() => kiwi.clock.now);
    relay.attest = ({ message }) => forged.about(message, { isScam: true });
    const app = await kiwi.link();
    expect(notes.keys).toBe(1);
    for (let time = 0; time < 5; time++) expect(await app.say('wc_sessionPing')).toBeDefined();
    expect(notes.keys).toBe(1);
    // The server can have a new key by now.
    kiwi.clock.now += 2 * MINUTE;
    await app.say('wc_sessionPing');
    expect(notes.keys).toBe(2);
    relay.attest = ({ message }) => hints.about(message);
    await app.say('wc_sessionPing');
    expect(notes.keys).toBe(2);
  });

  test('is not worth waiting for', async () => {
    kiwi.walletConnect.relay.attest = attest({ isScam: true });
    vi.spyOn(kiwi.walletConnect.way, 'loadHintKey').mockRejectedValue(new Error('Offline'));
    kiwi.restart();
    const app = await kiwi.app();
    await kiwi.tell('linkApp', { link: app.link });
    expect((await waiting())?.cautions).toEqual([]);
  });
});

describe('a sign-in for a website', () => {
  const signIn = (domain: string) =>
    toHex(
      `${domain} wants you to sign in with your Ethereum account:\n${ME}\n\nURI: https://${domain}\nVersion: 1`,
    );
  const cautionsFor = async (domain: string, url?: string) => {
    const app = await kiwi.link(url === undefined ? {} : { url });
    void app.request('personal_sign', [signIn(domain), ME]);
    await kiwi.rest();
    const wish = (await waiting())?.wish;
    await reject();
    return wish?.kind === 'message' ? wish.cautions : undefined;
  };

  test('is a risk, even if the app names the same one, because it could be anybody', async () => {
    expect(await cautionsFor('swap.example')).toEqual([
      { kind: 'unproven-site', isDangerous: true, of: 'swap.example' },
    ]);
  });

  test('is a trap if the app names another one, or none', async () => {
    const trap = [{ kind: 'other-site', isDangerous: true, of: 'bank.example' }];
    expect(await cautionsFor('bank.example')).toEqual(trap);
    expect(await cautionsFor('bank.example', 'swap')).toEqual(trap);
  });
});
