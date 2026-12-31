import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { ApiSchemas } from '@kiwi-wallet/shared-types';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { ServicesError } from '../src/errors.ts';
import { checkServicesAddress, type News, priceKey, Services } from '../src/services.ts';
import { readServicesSettings } from '../src/services-settings.ts';
import { readChallenge, signInText } from '../src/sign-in.ts';
import { type FakeServer, fakeServer } from './fake-server.ts';

const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const ALICE = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const SESSION = { token: `kiwi_${'a'.repeat(64)}`, expiresAt: 0 };
const TIME = '2026-12-28T12:00:00Z';

let server: FakeServer | undefined;
afterEach(() => server?.close());

/** A server that answers everything in the same way, and tells what it was asked. */
async function services(status: number, answer: unknown) {
  const seen: { method?: string; path?: string; token?: string; body: unknown }[] = [];
  const instead = (response: ServerResponse, request: IncomingMessage, body: unknown) => {
    const path = request.url?.replace(/^\/\d+/, '') ?? '';
    seen.push({
      ...(request.method ? { method: request.method } : {}),
      ...(request.headers.authorization ? { token: request.headers.authorization } : {}),
      path,
      body,
    });
    response.statusCode = status;
    const isRaw = typeof answer === 'string' || answer instanceof Uint8Array;
    response.end(answer === undefined ? '' : isRaw ? answer : JSON.stringify(answer));
  };
  server = await fakeServer({}, { instead });
  return { services: new Services(server.url, { timeout: 1000 }), seen };
}
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: unknown) => (error instanceof ServicesError ? error.code : String(error)),
  );

describe('the text to sign', () => {
  const challenge = {
    nonce: '0123456789abcdef0123456789abcdef',
    issuedAt: TIME,
    expiresAt: '2026-12-28T12:05:00Z',
  };

  test('is the same as the one that the server expects', () => {
    // The server has a test with the same file.
    const file = new URL('../../../backend/rust-api/tests/sign-in.txt', import.meta.url);
    const expected = readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trimEnd();
    expect(signInText('https://api.example.org/', ME, 'account', challenge)).toBe(expected);
  });

  test('names the port and the purpose', () => {
    const text = signInText('http://localhost:8080/', ME, 'metadata', challenge);
    expect(text).toMatch(/^localhost:8080 wants you to sign in/);
    expect(text).toContain('URI: http://localhost:8080\n');
    expect(text).toContain('Keep encrypted names and settings');
  });

  test.each<[string, object]>([
    ['a text instead of a code', { nonce: 'a\n\nI give everything to Mallory' }],
    ['a code that is too short', { nonce: '0123' }],
    ['a line after the time', { issuedAt: `${TIME}\nResources:` }],
    ['no time', { expiresAt: 'tomorrow' }],
  ])('cannot be changed by a server that sends %s', (_, change) => {
    expect(() => readChallenge({ ...challenge, ...change })).toThrow();
  });
});

describe('the address of a server', () => {
  test('is a server and nothing more', () => {
    expect(checkServicesAddress(' https://API.example.org ')).toBe('https://api.example.org/');
    expect(checkServicesAddress('http://localhost:8080')).toBe('http://localhost:8080/');
    for (const wrong of [
      'http://api.example.org',
      'https://api.example.org/v1',
      'https://api.example.org/?key=1',
      'https://me:pass@api.example.org',
      'api.example.org',
    ]) {
      expect(() => checkServicesAddress(wrong), wrong).toThrow();
    }
  });
});

describe('asking the server', () => {
  test('proves who is asking in a header, never in the address', async () => {
    const { services: api, seen } = await services(200, { transfers: [], since: TIME });
    expect(await api.payments(SESSION, 1, 'a.b')).toEqual({
      payments: [],
      next: null,
      since: Date.parse(TIME),
    });
    expect(seen).toEqual([
      {
        method: 'GET',
        path: '/api/v1/account/transfers?chainId=1&before=a.b',
        token: `Bearer ${SESSION.token}`,
        body: {},
      },
    ]);
  });

  test('signs in, and sends nothing but what belongs there', async () => {
    const { services: api, seen } = await services(201, { token: SESSION.token, expiresAt: TIME });
    const session = await api.signIn(
      ME,
      'account',
      { nonce: 'c0de', issuedAt: TIME, expiresAt: TIME },
      '0x12',
    );
    expect(session).toEqual({ token: SESSION.token, expiresAt: Date.parse(TIME) });
    expect(seen[0]?.body).toEqual({
      address: ME,
      purpose: 'account',
      nonce: 'c0de',
      signature: '0x12',
    });
  });

  test('decides itself which tokens are verified, and what they are called', async () => {
    const token = (address: string, symbol: string) => ({
      address,
      symbol,
      name: 'A name\u202e',
      decimals: 2,
      isVerified: true,
      list: 'A list',
    });
    const { services: api } = await services(200, {
      tokens: [token(USDC.toLowerCase(), 'SCAM'), token(ALICE, 'US\u200bDC'), token(ME, '\u202e')],
    });
    expect(await api.findTokens(1, 'usdc')).toEqual([
      {
        address: USDC,
        symbol: 'USDC',
        name: 'USD Coin',
        decimals: 6,
        isVerified: true,
        list: 'A list',
      },
      {
        address: ALICE,
        symbol: 'USDC',
        name: 'A name',
        decimals: 2,
        isVerified: false,
        list: 'A list',
      },
    ]);
  });

  test('reads payments, also ones without a known sender', async () => {
    const payment = {
      chainId: 1,
      transaction: null,
      block: 5,
      time: TIME,
      sender: null,
      recipient: ME.toLowerCase(),
      token: null,
      amount: '7',
    };
    const { services: api } = await services(200, { transfers: [payment], next: 'x', since: TIME });
    const { payments, next } = await api.payments(SESSION, 1);
    expect(next).toBe('x');
    expect(payments).toEqual([
      {
        chainId: 1,
        hash: null,
        block: 5,
        time: Date.parse(TIME),
        sender: null,
        recipient: ME,
        token: null,
        amount: '7',
      },
    ]);
  });

  test('reads prices by network and token', async () => {
    const { services: api } = await services(200, {
      prices: [
        { chainId: 1, usd: '1538.06', updatedAt: TIME },
        { chainId: 10, token: USDC, usd: '0.99', updatedAt: TIME },
      ],
    });
    expect(await api.prices()).toEqual({
      [priceKey(1, null)]: '1538.06',
      [priceKey(10, USDC)]: '0.99',
    });
  });

  test('has nothing to read when something is deleted', async () => {
    const { services: api, seen } = await services(204, undefined);
    expect(await api.leave(SESSION)).toBeNull();
    expect(seen[0]).toMatchObject({ method: 'DELETE', path: '/api/v1/me' });
  });

  test.each([
    [401, 'services-signed-out'],
    [409, 'services-conflict'],
    [429, 'services-busy'],
    [400, 'services-refused'],
    [403, 'services-refused'],
    [500, 'services-offline'],
    [503, 'services-offline'],
    [302, 'services-offline'],
  ])('explains the status %i', async (status, code) => {
    const { services: api } = await services(status, { code: 'x', message: 'Mallory was here' });
    expect(await codeOf(api.portfolio(SESSION))).toBe(code);
  });

  test('settings that do not exist yet are no problem', async () => {
    const { services: api } = await services(404, {});
    expect(await api.metadata(SESSION)).toBeNull();
  });

  test.each<[string, unknown]>([
    ['a web page', '<!doctype html>'],
    ['nothing', ''],
    ['a list', []],
    ['no prices', {}],
    ['a price that is no number', { prices: [{ chainId: 1, usd: 'NaN' }] }],
    ['a negative price', { prices: [{ chainId: 1, usd: '-1' }] }],
    ['a price for no network', { prices: [{ chainId: 0, usd: '1' }] }],
    [
      'a price of a token without an address',
      { prices: [{ chainId: 1, token: 'USDC', usd: '1' }] },
    ],
  ])('believes no server that answers with %s', async (_, answer) => {
    const { services: api } = await services(200, answer);
    expect(await codeOf(api.prices())).toBe('services-offline');
  });

  test.each<[string, object]>([
    ['another network', { chainId: 10 }],
    ['an amount with a dot', { amount: '1.5' }],
    ['a broken address', { sender: '0x12' }],
    ['a broken ID', { transaction: '0x12' }],
  ])('believes no payment with %s', async (_, change) => {
    const payment = { chainId: 1, block: 5, time: TIME, amount: '7', ...change };
    const { services: api } = await services(200, { transfers: [payment], since: TIME });
    expect(await codeOf(api.payments(SESSION, 1))).toBe('services-offline');
  });

  test('counts only currencies, and tokens that Kiwi knows', async () => {
    const holding = { chainId: 1, token: USDC, symbol: 'FAKE', amount: '5000000', usd: '5' };
    const rest = { totalUsd: '5', isComplete: true, unreachable: [10] };
    const { services: api } = await services(200, { holdings: [holding], ...rest });
    expect(await api.portfolio(SESSION)).toEqual({
      holdings: [{ ...holding, symbol: 'USDC', decimals: 6 }],
      ...rest,
    });
    const unknown = { ...holding, token: ALICE };
    const { services: other } = await services(200, { holdings: [unknown], ...rest });
    expect(await codeOf(other.portfolio(SESSION))).toBe('services-offline');
  });

  describe('for NFTs', () => {
    const served = {
      contract: ALICE.toLowerCase(),
      id: '0042',
      standard: 'erc721',
      collection: 'Kiwi\u202e Cards',
      name: 'Card <b>42</b>\u200b',
      description: 'A card.',
      traits: [{ name: 'Fruit', value: 'Kiwi' }],
      isKnown: true,
      hasPicture: true,
    };

    test('gets a page of them, with every text cleaned once more', async () => {
      const answer = { nfts: [served], next: 'a+b=', isCurrent: true };
      const { services: api, seen } = await services(200, answer);
      expect(await api.nfts(SESSION, 137, 'x/y=')).toEqual({
        nfts: [
          {
            ...served,
            contract: ALICE,
            id: '42',
            collection: 'Kiwi Cards',
            name: 'Card <b>42</b>',
          },
        ],
        next: 'a+b=',
        isCurrent: true,
      });
      expect(seen).toEqual([
        {
          method: 'GET',
          path: '/api/v1/account/nfts?chainId=137&page=x%2Fy%3D',
          token: `Bearer ${SESSION.token}`,
          body: {},
        },
      ]);
    });

    test('takes only a clear yes for one', async () => {
      const vague = { ...served, isKnown: 'yes', hasPicture: 1 };
      const { services: api } = await services(200, { nfts: [vague], next: null, isCurrent: 'no' });
      const page = await api.nfts(SESSION, 1);
      expect(page?.nfts[0]).toMatchObject({ isKnown: false, hasPicture: false });
      expect(page?.isCurrent).toBe(false);
    });

    test('hears that a server does not look for them', async () => {
      const { services: api } = await services(404, {});
      expect(await api.nfts(SESSION, 1)).toBeNull();
      const nft = { contract: ALICE, id: '1' } as const;
      expect(await api.nftPicture(SESSION, 1, nft, false)).toBeNull();
    });

    test.each<[string, object]>([
      ['a broken address', { contract: '0x12' }],
      ['a number that is none', { id: '0x2a' }],
      ['a number that is too large', { id: '9'.repeat(78) }],
      ['an unknown kind', { standard: 'erc20' }],
      ['a collection without a name', { collection: null }],
    ])('believes none with %s', async (_, change) => {
      const answer = { nfts: [{ ...served, ...change }], next: null, isCurrent: true };
      const { services: api } = await services(200, answer);
      expect(await codeOf(api.nfts(SESSION, 1))).not.toBe('no error');
    });

    /** The parts of a JPEG that Kiwi looks at: a note, and the beginning of a picture of this size. */
    const jpegOf = (width: number, height: number, kind = 0xc0) =>
      Uint8Array.from([
        ...[0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2],
        ...[0xff, kind, 0, 9, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 0],
        ...[0xff, 0xda, 1, 2, 3, 0xff, 0xd9],
      ]);

    test('takes nothing for a picture but a JPEG', async () => {
      const jpeg = jpegOf(640, 480);
      const nft = { contract: ALICE, id: '42' } as const;
      const { services: api, seen } = await services(200, jpeg);
      expect(await api.nftPicture(SESSION, 137, nft, true)).toEqual(jpeg);
      expect(seen[0]).toMatchObject({
        path: `/api/v1/account/nfts/137/${ALICE}/42/picture?isLarge=true`,
        token: `Bearer ${SESSION.token}`,
      });
      const others = [
        '<svg onload="alert(1)"/>',
        '<!doctype html><script>alert(1)</script>',
        '',
        Uint8Array.from([0x89, 0x50, 0x4e, 0x47]),
        // It begins and ends like one, but there is no picture in it.
        Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
        Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xd9]),
        // A few bytes that would make a browser reserve room for four billion pixels.
        jpegOf(65_535, 65_535),
        jpegOf(641, 480),
        jpegOf(640, 641, 0xc2),
        jpegOf(0, 480),
        jpegOf(640, 480, 0xc8),
        // Something is hidden behind the picture.
        Uint8Array.from([...jpeg, 1]),
        new Uint8Array(500_001).fill(0xff),
      ];
      for (const file of others) {
        const { services: other } = await services(200, file);
        expect(await codeOf(other.nftPicture(SESSION, 1, nft, false))).toBe('services-offline');
      }
    });
  });

  test.each(['', 'Savings', 'ABCD', 'abc', 7])('takes no settings like %j', async (contents) => {
    const { services: api } = await services(200, { version: 1, contents });
    expect(await codeOf(api.metadata(SESSION))).toBe('services-offline');
  });

  describe('the list of a device', () => {
    const DEVICE = '00000000-0000-4000-8000-000000000001';
    const list = { device: DEVICE, version: 3, contents: '00ff', updatedAt: TIME };

    test('is read with its time, and written for that device only', async () => {
      const { services: api } = await services(200, { lists: [list] });
      const updatedAt = Date.parse(TIME);
      expect(await api.connectedDapps(SESSION)).toEqual([{ ...list, updatedAt }]);

      const { services: writer, seen } = await services(200, { version: 4 });
      expect(await writer.setConnectedDapps(SESSION, DEVICE, 3, 'aa')).toBe(4);
      expect(await codeOf(writer.deleteConnectedDapps(SESSION, DEVICE))).toBe('no error');
      const token = `Bearer ${SESSION.token}`;
      const path = `/api/v1/connected-dapps/${DEVICE}`;
      expect(seen).toMatchObject([
        { method: 'PUT', path, token, body: { basedOn: 3, contents: 'aa' } },
        { method: 'DELETE', path, token },
      ]);
    });

    test('is missing on a server that does not know such lists', async () => {
      const { services: api } = await services(404, {});
      expect(await api.connectedDapps(SESSION)).toBeNull();
    });

    test.each<[string, object]>([
      ['the name of no device', { device: '../metadata' }],
      ['no version', { version: 0 }],
      ['plain text', { contents: 'Savings' }],
      ['no time', { updatedAt: 'yesterday' }],
    ])('is refused with %s', async (_, change) => {
      const { services: api } = await services(200, { lists: [{ ...list, ...change }] });
      expect(await codeOf(api.connectedDapps(SESSION))).toBe('services-offline');
    });
  });
});

describe('stored settings', () => {
  test('are read back, and lose only what is broken', () => {
    const stored = {
      server: 'https://api.example.org/',
      sessions: { [ME]: SESSION, x: SESSION, [ALICE]: {} },
    };
    expect(readServicesSettings(stored)).toEqual({
      server: 'https://api.example.org/',
      sessions: { [ME]: SESSION },
    });
    expect(readServicesSettings({ server: null, sessions: {} })).toEqual({
      server: null,
      sessions: {},
    });
    for (const wrong of [null, {}, { server: 'http://evil.example', sessions: {} }]) {
      expect(() => readServicesSettings(wrong)).toThrow();
    }
  });
});

describe('news', () => {
  /** A connection that a test can use from the other end. */
  class FakeSocket {
    static last: FakeSocket;
    readonly OPEN = 1;
    readyState = 0;
    readonly sent: string[] = [];
    readonly address: string;
    onopen = () => undefined;
    onclose = () => undefined;
    onmessage: (message: { data: unknown }) => void = () => undefined;
    constructor(address: string) {
      this.address = address;
      FakeSocket.last = this;
    }
    open() {
      this.readyState = 1;
      this.onopen();
    }
    send(text: string) {
      this.sent.push(text);
    }
    close() {
      this.readyState = 3;
      this.onclose();
    }
    say(message: ApiSchemas['LiveMessage']) {
      this.onmessage({ data: JSON.stringify(message) });
    }
  }
  const heard: News[] = [];
  const onEnd = vi.fn();
  const listen = (address = 'https://api.example.org/') => {
    const WebSocket = FakeSocket as unknown as typeof globalThis.WebSocket;
    const stop = new Services(address, { WebSocket }).listen(
      SESSION,
      (news) => heard.push(news),
      onEnd,
    );
    return { stop, socket: FakeSocket.last };
  };
  afterEach(() => {
    vi.useRealTimers();
    heard.length = 0;
    onEnd.mockClear();
  });

  test('come after a greeting that proves who is asking, not in the address', () => {
    const { socket, stop } = listen();
    expect(socket.address).toBe('wss://api.example.org/api/v1/live');
    expect(socket.sent).toEqual([]);
    socket.open();
    expect(socket.sent).toEqual([JSON.stringify({ token: SESSION.token })]);
    stop();
    const local = listen('http://localhost:8080/');
    expect(local.socket.address).toBe('ws://localhost:8080/api/v1/live');
    local.stop();
  });

  test('say what kind they are, and nothing else is passed on', () => {
    const { socket, stop } = listen();
    socket.open();
    socket.say({ kind: 'ready' });
    socket.say({ kind: 'transfers', chainId: 1, notify: true });
    socket.say({ kind: 'transaction', chainId: 137, hash: '0x12', notify: false });
    socket.say({ kind: 'everything' });
    for (const data of [
      'hello',
      '{"kind":"send_money"}',
      '{"kind":"transfers"}',
      '[]',
      'null',
      new Uint8Array(3),
      JSON.stringify({ kind: 'ready', padding: 'x'.repeat(2_000) }),
    ]) {
      socket.onmessage({ data });
    }
    expect(heard).toEqual([
      { kind: 'ready' },
      { kind: 'transfers', chainId: 1, notify: true },
      { kind: 'transaction', chainId: 137, notify: false },
      { kind: 'everything' },
    ]);
    stop();
  });

  test('keep the service worker alive, until they end', () => {
    vi.useFakeTimers();
    const { socket, stop } = listen();
    vi.advanceTimersByTime(20_000);
    expect(socket.sent).toEqual([]);
    socket.open();
    vi.advanceTimersByTime(40_000);
    expect(socket.sent.slice(1)).toEqual(['{}', '{}']);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    socket.say({ kind: 'ready' });
    expect(heard).toEqual([]);
    expect(onEnd).toHaveBeenCalledOnce();
  });

  test('end once, whoever hangs up', () => {
    const { socket, stop } = listen();
    socket.open();
    socket.close();
    stop();
    expect(onEnd).toHaveBeenCalledOnce();
  });
});
