// @vitest-environment node
import { toHex } from 'viem';
import { describe, expect, test } from 'vitest';

import {
  checkName,
  describeMessage,
  describeTypedData,
  showHidden,
} from '../src/background/site-messages.ts';
import {
  findSite,
  forgetSite,
  isSiteOrigin,
  readSites,
  saveSite,
  type Sites,
} from '../src/background/site-settings.ts';

const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const OTHER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const APP = 'https://app.example';

const site = (origin: string) => ({ kind: 'site', origin }) as const;
const describeText = (text: string, origin = APP) => describeMessage(toHex(text), site(origin), ME);
const kinds = (text: string, origin?: string) =>
  describeText(text, origin).cautions.map(({ kind }) => kind);

describe('a message', () => {
  test('that is text shows exactly that text', () => {
    const text = 'Vote “yes”\n\tعربي, 日本語, ñ, 👩‍👩‍👧‍👦 🏳️‍🌈 👨🏽‍🚀';
    expect(describeText(text)).toEqual({
      kind: 'message',
      text,
      bytes: toHex(text),
      cautions: [],
    });
  });

  test.each<[string, `0x${string}`]>([
    ['a hash', `0x${'c3'.repeat(32)}`],
    ['half a letter', '0x68656c6cc3'],
    ['a zero', '0x68650068'],
    ['an escape character', '0x1b5b33316d'],
  ])('with %s is called unreadable, and never shown as text', (_, bytes) => {
    expect(describeMessage(bytes, site(APP), ME)).toEqual({
      kind: 'message',
      text: null,
      bytes,
      cautions: [{ kind: 'unreadable', isDangerous: true }],
    });
  });

  test('that is empty is an empty text', () => {
    expect(describeMessage('0x', site(APP), ME)).toMatchObject({ text: '', cautions: [] });
  });

  test.each([
    ['turns the text around', 'pay \u202e001', 'pay [U+202E]001'],
    ['takes up no space', 'app\u200b.example', 'app[U+200B].example'],
    ['is at the very beginning', '\ufeffHello', '[U+FEFF]Hello'],
    ['joins letters instead of pictures', 'a\u200db', 'a[U+200D]b'],
    ['has a place in no alphabet', '\u{e0041}x', '[U+E0041]x'],
  ])('with a character that %s shows it', (_, text, shown) => {
    expect(describeText(text)).toMatchObject({
      text: shown,
      cautions: [{ kind: 'hidden-characters', isDangerous: false }],
    });
    expect(showHidden(shown)).toBe(shown);
  });
});

describe('a message that signs the user in', () => {
  const signIn = (domain: string, address = ME) =>
    `${domain} wants you to sign in with your Ethereum account:\n${address}\n\nWelcome.\n\nURI: https://${domain}\nVersion: 1\nChain ID: 1\nNonce: 32891756\nIssued At: 2026-12-29T10:00:00Z`;

  test('is fine for the website that asks', () => {
    expect(kinds(signIn('app.example'))).toEqual([]);
    expect(kinds(signIn('https://app.example'))).toEqual([]);
    expect(kinds(signIn('APP.example', ME.toLowerCase()))).toEqual([]);
    expect(kinds(signIn('localhost:3000'), 'http://localhost:3000')).toEqual([]);
  });

  test.each([
    ['another website', 'bank.example', 'bank.example'],
    ['another port', 'app.example:8443', 'app.example:8443'],
    ['a longer name', 'app.example.evil.example', 'app.example.evil.example'],
    ['a name with invisible characters', 'app\u200b.example', 'app[U+200B].example'],
  ])('is dangerous if it is for %s', (_, domain, of) => {
    expect(describeText(signIn(domain)).cautions).toContainEqual({
      kind: 'other-site',
      isDangerous: true,
      of,
    });
  });

  test('is dangerous if it names another account', () => {
    expect(kinds(signIn('app.example', OTHER))).toEqual(['other-account']);
  });
});

describe('typed data', () => {
  const data = (domainTypes: object[], domain: object, contents = 'Hello') => ({
    types: {
      EIP712Domain: domainTypes as { name: string; type: string }[],
      Mail: [{ name: 'contents', type: 'string' }],
    },
    primaryType: 'Mail',
    domain: domain as Record<string, unknown>,
    message: { contents },
  });
  const chainId = { name: 'chainId', type: 'uint256' };

  test('that Kiwi cannot explain says so', () => {
    const { purpose, cautions, title } = describeTypedData(data([chainId], { chainId: 1 }), 1);
    expect({ purpose, title }).toEqual({ purpose: 'unknown', title: 'Mail' });
    expect(cautions).toEqual([{ kind: 'unknown-purpose', isDangerous: false }]);
  });

  test('that is good on every network says so', () => {
    const { cautions } = describeTypedData(data([], {}), 1);
    expect(cautions).toContainEqual({ kind: 'every-network', isDangerous: false });
  });

  test('shows characters that nobody would see', () => {
    const { message, cautions } = describeTypedData(data([chainId], { chainId: 1 }, 'a\u202eb'), 1);
    expect(message).toEqual([{ name: 'contents', type: 'string', value: 'a[U+202E]b' }]);
    expect(cautions).toContainEqual({ kind: 'hidden-characters', isDangerous: false });
  });
});

describe('the name of a website', () => {
  test.each([
    ['https://xn--pple-43d.com', 1],
    ['https://app.xn--mnchen-3ya.de', 1],
    ['https://apple.com', 0],
    ['http://localhost:3000', 0],
  ])('%s has %d warnings', (origin, count) => {
    expect(checkName(origin)).toHaveLength(count);
  });

  test.each([
    ['https://app.example', true],
    ['https://app.example:8443', true],
    ['http://localhost', true],
    ['http://127.0.0.1:5173', true],
    ['http://app.example', false],
    ['http://localhost.evil.example', false],
    ['https://app.example/', false],
    ['https://app.example/path', false],
    ['HTTPS://app.example', false],
    ['https://user@app.example', false],
    ['chrome-extension://abc', false],
    ['data:text/html,x', false],
    ['null', false],
    ['', false],
    [undefined, false],
    [['https://app.example'], false],
  ])('%s is a website that Kiwi talks to: %s', (origin, expected) => {
    expect(isSiteOrigin(origin)).toBe(expected);
  });
});

describe('the list of connected websites', () => {
  const site = (connectedAt: number) => ({ account: ME, chainId: 1, connectedAt }) as const;

  test('finds only what is in it', () => {
    const sites = saveSite({}, APP, site(1));
    expect(findSite(sites, APP)).toEqual(site(1));
    for (const name of ['https://other.example', 'constructor', '__proto__', 'toString']) {
      expect(findSite(sites, name)).toBeUndefined();
    }
    expect(forgetSite(sites, APP)).toEqual({});
  });

  test('does not grow forever. The oldest makes room', () => {
    let sites: Sites = {};
    for (let at = 0; at < 205; at++) {
      sites = saveSite(sites, `https://${String(at)}.example`, site(at));
    }
    expect(Object.keys(sites)).toHaveLength(200);
    expect(findSite(sites, 'https://4.example')).toBeUndefined();
    expect(findSite(sites, 'https://5.example')).toEqual(site(5));
  });

  test('is read again without what makes no sense', () => {
    const stored = {
      [APP]: { ...site(1), extra: 'gone' },
      'http://app.example': site(1),
      'https://no-account.example': { chainId: 1, connectedAt: 1 },
      'https://no-network.example': { ...site(1), chainId: 'one' },
      'https://nothing.example': null,
    };
    expect(readSites(stored)).toEqual({ [APP]: site(1) });
    expect(() => readSites(null)).toThrow();
  });
});
