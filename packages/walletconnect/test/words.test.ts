import { describe, expect, test } from 'vitest';

import { channelOf } from '../src/channel.ts';
import { type Incoming, type Proposal, readChain, readIncoming } from '../src/incoming.ts';
import { readAppLink } from '../src/link.ts';
import specification from './vectors/specification.json' with { type: 'json' };

const NOW = 1_798_700_000_000;
const MINUTE = 60_000;
const KEY = specification.link.symKey;
const { topic } = channelOf(KEY);
const link = (changes: Record<string, string | null> = {}, before = `wc:${topic}@2`) => {
  const parts = new URLSearchParams({
    'relay-protocol': 'irn',
    symKey: KEY,
    expiryTimestamp: String(NOW / 1000 + 120),
  });
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) parts.delete(name);
    else parts.set(name, value);
  }
  return `${before}?${parts.toString()}`;
};
const codeOf = (action: () => unknown): unknown => {
  try {
    action();
    return 'no error';
  } catch (error) {
    return (error as { code?: string }).code;
  }
};

describe('the link of an app', () => {
  test('leads to a line, for as long as the app says', () => {
    expect(readAppLink(link(), NOW)).toEqual({ topic, key: KEY, expiresAt: NOW + 2 * MINUTE });
    // People copy more than they want to.
    expect(readAppLink(`\n  ${link()} `, NOW)).toMatchObject({ topic });
    // Apps add what they like.
    const more = link({ methods: '[wc_sessionPropose],[wc_sessionAuthenticate]', other: 'x' });
    expect(readAppLink(more, NOW)).toMatchObject({ topic });
  });

  test('is good for five minutes at most, whatever it says', () => {
    const inFive = { expiresAt: NOW + 5 * MINUTE };
    expect(readAppLink(link({ expiryTimestamp: null }), NOW)).toMatchObject(inFive);
    expect(readAppLink(link({ expiryTimestamp: 'soon' }), NOW)).toMatchObject(inFive);
    const nextYear = link({ expiryTimestamp: String(NOW / 1000 + 365 * 86_400) });
    expect(readAppLink(nextYear, NOW)).toMatchObject(inFive);
  });

  test('is refused once its time is over', () => {
    expect(codeOf(() => readAppLink(link(), NOW + 2 * MINUTE))).toBe('app-link-old');
    // The first version was switched off long ago.
    const first = `wc:8a5e5bdc-a0e4-4702-ba63-8f1a5655744f@1?bridge=https%3A%2F%2Fbridge.example&key=${KEY}`;
    expect(codeOf(() => readAppLink(first, NOW))).toBe('app-link-old');
  });

  test.each([
    ['nothing', ''],
    ['another address', 'https://app.example/?uri=wc:1'],
    ['a line with another name', link({}, `wc:${'0'.repeat(64)}@2`)],
    ['no name', link({}, 'wc:@2')],
    ['no version', link({}, `wc:${topic}`)],
    ['a version of the future', link({}, `wc:${topic}@3`)],
    ['no key', link({ symKey: null })],
    ['half a key', link({ symKey: KEY.slice(32) })],
    ['a key with a wrong letter', link({ symKey: `${KEY.slice(1)}0` })],
    ['another way to talk', link({ 'relay-protocol': 'waku' })],
    ['no way to talk', link({ 'relay-protocol': null })],
    ['a key of an account', `0x${KEY}`],
  ])('is refused with %s', (_, text) => {
    expect(codeOf(() => readAppLink(text, NOW))).toBe('app-link');
  });
});

const PUBLIC_KEY = 'a3ad5e26070ddb2809200c6f56e739333512015bceeadbb8ea1731c4c7ddb207';
const propose = (fields: Record<string, unknown> = {}): Incoming =>
  readIncoming(
    {
      id: 7,
      jsonrpc: '2.0',
      method: 'wc_sessionPropose',
      params: {
        relays: [{ protocol: 'irn' }],
        proposer: {
          publicKey: PUBLIC_KEY,
          metadata: { name: 'Swap', url: 'https://swap.example', description: '', icons: [] },
        },
        requiredNamespaces: {},
        optionalNamespaces: {},
        expiryTimestamp: NOW / 1000 + 300,
        ...fields,
      },
    },
    NOW,
  );
const read = (fields?: Record<string, unknown>): Proposal | undefined => {
  const incoming = propose(fields);
  return incoming.kind === 'proposal' ? incoming.proposal : undefined;
};
const family = (chains: unknown, methods: unknown = [], events: unknown = []) => ({
  chains,
  methods,
  events,
});

describe('an app that wants to connect', () => {
  test('says who it is and what it can use', () => {
    const wants = {
      requiredNamespaces: { eip155: family(['eip155:1'], ['eth_sign'], ['connect']) },
      optionalNamespaces: { eip155: family(['eip155:1', 'eip155:10'], ['personal_sign']) },
    };
    expect(propose(wants)).toEqual({
      kind: 'proposal',
      id: 7,
      proposal: {
        id: 7,
        publicKey: PUBLIC_KEY,
        name: 'Swap',
        url: 'https://swap.example',
        chains: ['eip155:1', 'eip155:10'],
        needs: { chains: ['eip155:1'], methods: ['eth_sign'], events: ['connect'] },
        expiresAt: NOW + 5 * MINUTE,
      },
    });
  });

  // The numbers are those of "Validation test cases" in the specification.
  test.each<[string, object, object]>([
    [
      '1.1 no wishes, only needs',
      { requiredNamespaces: { 'eip155:10': { methods: ['personal_sign'], events: [] } } },
      {
        chains: ['eip155:10'],
        needs: { chains: ['eip155:10'], methods: ['personal_sign'], events: [] },
      },
    ],
    [
      '1.3 a family and a single network',
      {
        requiredNamespaces: {
          eip155: family(['eip155:1', 'eip155:137'], ['eth_sign']),
          'eip155:10': { methods: ['personal_sign'], events: [] },
        },
      },
      {
        chains: ['eip155:1', 'eip155:137', 'eip155:10'],
        needs: {
          chains: ['eip155:1', 'eip155:137', 'eip155:10'],
          methods: ['eth_sign', 'personal_sign'],
          events: [],
        },
      },
    ],
    [
      '1.5 no methods and no events',
      { requiredNamespaces: { eip155: family(['eip155:1']) } },
      { chains: ['eip155:1'] },
    ],
    ['1.9 nothing at all', {}, { chains: [], needs: { chains: [], methods: [], events: [] } }],
    [
      'other kinds of networks',
      { optionalNamespaces: { solana: family(['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp']) } },
      { chains: ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'] },
    ],
    [
      'fields that are missing',
      { requiredNamespaces: undefined, optionalNamespaces: null },
      { chains: [] },
    ],
  ])('can have %s', (_, wants, expected) => {
    expect(read({ ...wants })).toMatchObject(expected);
  });

  test.each<[string, object]>([
    ['1.4 a network without a family', { requiredNamespaces: { eip155: family(['42']) } }],
    ['1.7 a family without a name', { requiredNamespaces: { '': family([':1']) } }],
    ['1.8 one wrong part', { requiredNamespaces: { a: family(['eip155:1']), b: { chains: 5 } } }],
    ['a list that is none', { requiredNamespaces: [] }],
    ['a text', { optionalNamespaces: 'eip155' }],
    ['methods that are no words', { optionalNamespaces: { eip155: family(['eip155:1'], [5]) } }],
    [
      'far too many methods',
      { optionalNamespaces: { eip155: family(['eip155:1'], Array(201).fill('x')) } },
    ],
    [
      'a very long word',
      { optionalNamespaces: { eip155: family(['eip155:1'], ['x'.repeat(101)]) } },
    ],
    ['no key', { proposer: { metadata: {} } }],
    ['a key that is none', { proposer: { publicKey: 'x', metadata: {} } }],
    ['nobody', { proposer: null }],
  ])('is not understood with %s', (_, wants) => {
    expect(propose({ ...wants })).toEqual({ kind: 'proposal', id: 7, proposal: undefined });
  });

  test('cannot make up numbers for networks', () => {
    expect(readChain('eip155:8453')).toBe(8453);
    const wrong = ['eip155:0', 'eip155:01', 'eip155:1e3', 'eip155:0x1', 'eip155:', 'solana:1', 5];
    for (const chain of [...wrong, 'eip155:99999999999999999', 'eip155:1:0x00', ' eip155:1']) {
      expect(readChain(chain), String(chain)).toBeUndefined();
    }
  });

  test('can have any name, but no endless one', () => {
    const metadata = { name: 'x'.repeat(5000), url: 'y'.repeat(5000) };
    const { name, url } = read({ proposer: { publicKey: PUBLIC_KEY, metadata } }) ?? {};
    expect([name?.length, url?.length]).toEqual([300, 300]);
    const nameless = read({ proposer: { publicKey: PUBLIC_KEY, metadata: { name: 5 } } });
    expect(nameless).toMatchObject({ name: '', url: '' });
  });
});

describe('everything else that an app can say', () => {
  const say = (method: string, params: unknown = {}, id: unknown = 8) =>
    readIncoming({ id, jsonrpc: '2.0', method, params }, NOW);

  test('a question, like the one of a website', () => {
    const request = { method: 'personal_sign', params: ['0x00', '0x01'] };
    const usual = { kind: 'request', id: 8, ...request, chainId: 10, expiresAt: NOW + 5 * MINUTE };
    expect(say('wc_sessionRequest', { request, chainId: 'eip155:10' })).toEqual(usual);

    const later = { ...request, expiryTimestamp: NOW / 1000 + 3600 };
    expect(say('wc_sessionRequest', { request: later, chainId: 'eip155:10' })).toEqual({
      ...usual,
      expiresAt: NOW + 60 * MINUTE,
    });
    const never = { ...request, expiryTimestamp: 9_000_000_000_000 };
    expect(say('wc_sessionRequest', { request: never, chainId: 'eip155:10' })).toMatchObject({
      expiresAt: NOW + 7 * 24 * 60 * MINUTE,
    });
    const elsewhere = say('wc_sessionRequest', { request, chainId: 'solana:5eykt4UsFv8P8NJdT' });
    expect(elsewhere).toMatchObject({ kind: 'request', chainId: undefined });
  });

  test.each([
    ['wc_sessionPing', { kind: 'ping', id: 8 }],
    ['wc_pairingPing', { kind: 'ping', id: 8 }],
    ['wc_sessionDelete', { kind: 'goodbye', id: 8 }],
    // The app asks to connect as usual, too.
    ['wc_sessionAuthenticate', { kind: 'nothing' }],
    ['wc_pairingDelete', { kind: 'nothing' }],
    // Only the wallet decides about these.
    ['wc_sessionUpdate', { kind: 'unknown', id: 8 }],
    ['wc_sessionExtend', { kind: 'unknown', id: 8 }],
    ['wc_sessionSettle', { kind: 'unknown', id: 8 }],
    ['wc_sessionEvent', { kind: 'unknown', id: 8 }],
    ['constructor', { kind: 'unknown', id: 8 }],
    ['', { kind: 'unknown', id: 8 }],
  ])('%s', (method, expected) => {
    expect(say(method)).toEqual(expected);
  });

  test('a question without a question', () => {
    for (const params of [{}, { request: null }, { request: { method: 5 } }, null, []]) {
      expect(say('wc_sessionRequest', params)).toEqual({ kind: 'unknown', id: 8 });
    }
  });

  test('that it agrees, or that it does not', () => {
    expect(readIncoming({ id: 9, result: true }, NOW)).toEqual({ kind: 'nothing' });
    const refusal = readIncoming({ id: 9, error: { code: 1, message: 'No' } }, NOW);
    expect(refusal).toEqual({ kind: 'refusal', id: 9 });
  });

  test('something without a usable number, which nobody could answer', () => {
    for (const id of [null, '8', 1.5, 2 ** 60, NaN]) {
      expect(say('wc_sessionPing', {}, id)).toEqual({ kind: 'nothing' });
    }
    expect(readIncoming({ method: 'wc_sessionPing' }, NOW)).toEqual({ kind: 'nothing' });
    expect(readIncoming({}, NOW)).toEqual({ kind: 'nothing' });
  });
});
