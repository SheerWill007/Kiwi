// @vitest-environment node
import { NetworkError } from '@kiwi-wallet/blockchain-sdk';
import { WalletError } from '@kiwi-wallet/wallet-core';
import { describe, expect, test, vi } from 'vitest';

import { createListener } from '../src/background/listener.ts';
import { Later, takeTurns } from '../src/background/requests.ts';
import type { WalletService } from '../src/background/service.ts';
import { readRequest, type Reply } from '../src/protocol.ts';

const OWN = { id: 'kiwi', origin: 'chrome-extension://kiwi' };

/** A service in which only the given functions exist. */
const serviceWith = (functions: object) =>
  ({ afterwards: () => Promise.resolve(), ...functions }) as unknown as WalletService;

const ask = (listen: ReturnType<typeof createListener>, message: unknown, sender: object = OWN) =>
  new Promise<Reply | 'ignored'>((resolve) => {
    if (!listen(message, sender, resolve)) resolve('ignored');
  });

describe('who may ask', () => {
  const getState = vi.fn(() => Promise.resolve({ status: 'empty' }));
  const listen = createListener(serviceWith({ getState }), OWN, takeTurns());
  const message = { name: 'getState', fields: {} };

  test('answers its own pages', async () => {
    expect(await ask(listen, message)).toEqual({ ok: true, answer: { status: 'empty' } });
  });

  test.each([
    ['another extension', { id: 'other', origin: 'chrome-extension://other' }],
    ['a script of ours inside a web page', { id: 'kiwi', origin: 'https://example.com' }],
    ['a web page that claims to be us', { origin: 'https://example.com', url: OWN.origin }],
    ['a sender without an origin', { id: 'kiwi' }],
    ['nobody', {}],
  ])('ignores %s', async (_, sender) => {
    getState.mockClear();
    expect(await ask(listen, message, sender)).toBe('ignored');
    expect(getState).not.toHaveBeenCalled();
  });
});

describe('what may be asked', () => {
  test('accepts requests with exactly their own fields', () => {
    const valid = [
      { name: 'getState', fields: {} },
      { name: 'unlock', fields: { password: '' } },
      { name: 'addKiwi3Accounts', fields: { numbers: [1, 2] } },
      { name: 'confirmBackup', fields: { answers: [{ position: 1, word: 'test' }] } },
    ];
    for (const message of valid) expect(readRequest(message)).toBe(message);
  });

  test.each([
    ['nothing', undefined],
    ['text', 'getState'],
    ['no fields', { name: 'getState' }],
    ['an unknown request', { name: 'sendAllMoney', fields: {} }],
    ['a name every object has', { name: 'constructor', fields: {} }],
    ['a function that is not a request', { name: 'lockIfDue', fields: {} }],
    ['a missing field', { name: 'unlock', fields: {} }],
    ['an extra field', { name: 'getState', fields: { x: 1 } }],
    ['something next to the fields', { name: 'getState', fields: {}, x: 1 }],
    ['a number instead of text', { name: 'unlock', fields: { password: 1 } }],
    ['a list instead of text', { name: 'unlock', fields: { password: ['x'] } }],
    ['a fraction', { name: 'setAutoLock', fields: { minutes: 1.5 } }],
    ['text in a list of numbers', { name: 'addKiwi3Accounts', fields: { numbers: ['1'] } }],
    ['an endless list', { name: 'addKiwi3Accounts', fields: { numbers: Array(101).fill(1) } }],
    ['a broken answer', { name: 'confirmBackup', fields: { answers: [{ position: 1 }] } }],
  ])('refuses %s', async (_, message) => {
    expect(readRequest(message)).toBeUndefined();
    const reply = await ask(createListener(serviceWith({}), OWN, takeTurns()), message);
    expect(reply).toMatchObject({ ok: false, code: 'bad-request' });
  });
});

describe('what comes back', () => {
  const failing = (error: unknown) =>
    ask(
      createListener(serviceWith({ lock: () => Promise.reject(error as Error) }), OWN, takeTurns()),
      {
        name: 'lock',
        fields: {},
      },
    );

  test('is the reason, for expected problems', async () => {
    expect(await failing(new WalletError('wrong-password', 'Wrong password.'))).toEqual({
      ok: false,
      code: 'wrong-password',
      message: 'Wrong password.',
    });
  });

  test('is the reason, also when a server is the problem', async () => {
    const unreachable = () => Promise.reject(new NetworkError('no-server', 'Nobody answers.'));
    const service = serviceWith({ getLatestBlock: () => Promise.resolve(new Later(unreachable)) });
    const message = { name: 'getLatestBlock', fields: {} };
    expect(await ask(createListener(service, OWN, takeTurns()), message)).toEqual({
      ok: false,
      code: 'no-server',
      message: 'Nobody answers.',
    });
  });

  test('says nothing about unexpected ones, because they could contain anything', async () => {
    const reply = await failing(new Error('could not read "abandon ability able"'));
    expect(reply).toMatchObject({ ok: false, code: 'unexpected' });
    expect(JSON.stringify(reply)).not.toContain('abandon');
  });
});

test('requests wait for each other, also after one that failed or made no sense', async () => {
  const steps: string[] = [];
  const slow =
    (name: string, fails = false) =>
    async () => {
      steps.push(`${name} starts`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      steps.push(`${name} ends`);
      if (fails) throw new Error(name);
      return null;
    };
  const service = serviceWith({
    addAccount: slow('one', true),
    lock: slow('two'),
    touch: slow('three'),
  });
  const listen = createListener(service, OWN, takeTurns());
  await Promise.all(
    ['addAccount', 'nonsense', 'lock', 'touch'].map((name) => ask(listen, { name, fields: {} })),
  );
  expect(steps).toEqual([
    'one starts',
    'one ends',
    'two starts',
    'two ends',
    'three starts',
    'three ends',
  ]);
});

test('a slow server holds up nobody, least of all the lock', async () => {
  let answer: (block: number) => void = () => undefined;
  const block = new Promise<number>((resolve) => (answer = resolve));
  const service = serviceWith({
    getLatestBlock: () => Promise.resolve(new Later(() => block)),
    lock: () => Promise.resolve(null),
  });
  const listen = createListener(service, OWN, takeTurns());
  const slow = ask(listen, { name: 'getLatestBlock', fields: {} });
  expect(await ask(listen, { name: 'lock', fields: {} })).toEqual({ ok: true, answer: null });
  answer(1000);
  expect(await slow).toEqual({ ok: true, answer: 1000 });
});
