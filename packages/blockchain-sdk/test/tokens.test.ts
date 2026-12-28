import type { Address, Hex } from '@kiwi-wallet/shared-types';
import { encodeAbiParameters, encodeFunctionResult, getAddress, multicall3Abi, toHex } from 'viem';
import { afterEach, describe, expect, test } from 'vitest';

import { Connections } from '../src/connections.ts';
import { BUILT_IN } from '../src/networks.ts';
import { VERIFIED } from '../src/token-list.ts';
import {
  addToken,
  findToken,
  getBalances,
  hideToken,
  imitated,
  listTokens,
  lookUpToken,
  readTokenSettings,
  type Token,
} from '../src/tokens.ts';
import { type Answers, error, type FakeServer, fakeServer } from './fake-server.ts';

const ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const MINE: Token = {
  address: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
  symbol: 'MINE',
  name: 'My token',
  decimals: 9,
};

let server: FakeServer;
afterEach(() => {
  (server as FakeServer | undefined)?.close();
});
async function askServer(answers: Answers) {
  server = await fakeServer({ eth_chainId: '0x1', ...answers });
  return new Connections().to({ name: 'Ethereum', chainId: 1, servers: [server.url] });
}

describe('the list of verified tokens', () => {
  test('covers every network, without mistakes that a machine can find', () => {
    for (const { chainId, name, symbol } of BUILT_IN) {
      const tokens = VERIFIED[chainId] ?? [];
      expect(tokens.length, name).toBeGreaterThan(2);
      expect(new Set(tokens.map(({ address }) => address)).size, name).toBe(tokens.length);
      expect(new Set(tokens.map((token) => token.symbol)).size, name).toBe(tokens.length);
      for (const token of tokens) {
        expect(getAddress(token.address)).toBe(token.address);
        // Nobody may take a token for the currency of the network.
        expect(token.symbol).not.toBe(symbol);
      }
    }
  });
});

describe('the user’s tokens', () => {
  const added = addToken({}, 1, MINE);

  test('come after the verified ones, and are never called verified', () => {
    expect(listTokens(added, 1).at(-1)).toEqual({ ...MINE, isVerified: false, isHidden: false });
    expect(listTokens(added, 10).map(({ symbol }) => symbol)).not.toContain('MINE');
    expect(listTokens(added, 31337)).toEqual([]);
  });

  test('are added once, and shown again if they were hidden', () => {
    const hidden = hideToken(added, 1, MINE.address, true);
    expect(findToken(hidden, 1, MINE.address).isHidden).toBe(true);
    expect(addToken(hidden, 1, MINE)).toEqual(added);
  });

  test('cannot replace a verified one', () => {
    const usdc = findToken({}, 1, '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
    const settings = addToken({}, 1, { ...MINE, address: usdc.address });
    expect(findToken(settings, 1, usdc.address)).toMatchObject({
      symbol: 'USDC',
      isVerified: true,
    });
  });

  test('have a limit', () => {
    let settings = {};
    for (let count = 1; count <= 100; count++) {
      const address = getAddress(`0x${(0x1000 + count).toString(16).padStart(40, 'b')}`);
      settings = addToken(settings, 1, { ...MINE, address });
    }
    expect(() => addToken(settings, 1, MINE)).toThrow(/100 tokens/);
  });

  test('are read back as they were stored', () => {
    const settings = hideToken(
      hideToken(added, 1, MINE.address, true),
      1,
      VERIFIED[1]?.[2]?.address ?? '',
      true,
    );
    expect(readTokenSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
    // A token that Kiwi no longer lists does not stop the others.
    const old = { 1: { added: [MINE], hidden: [ACCOUNT] } };
    expect(readTokenSettings(old)).toEqual(added);
  });

  test.each([
    ['nothing', null],
    ['a list', { 1: [] }],
    ['a token without an address', { 1: { added: [{ ...MINE, address: '0x' }], hidden: [] } }],
    ['a token with odd decimals', { 1: { added: [{ ...MINE, decimals: 1e9 }], hidden: [] } }],
  ])('are refused when they are %s', (_, value) => {
    expect(() => readTokenSettings(value)).toThrow();
  });
});

describe('a token that pretends to be another', () => {
  test.each([
    ['USDC', 'USDC'],
    ['usdc', 'USDC'],
    ['U$DC', 'USDC'],
    ['USD₮', 'USDT'],
    ['USD', undefined],
    ['USD-C', 'USDC'],
    ['ＵＳＤＣ', 'USDC'],
    ['ETH', 'ETH'],
    ['MINE', undefined],
  ])('%s', (symbol, of) => {
    expect(imitated({ ...MINE, symbol }, 1, 'ETH')).toBe(of);
  });

  // Written as codes, because they look exactly like the real ones.
  test.each([
    ['a Cyrillic letter', 'USD\u0421', 'USDC'],
    ['only Cyrillic letters', '\u0415\u0422\u041d', 'ETH'],
    ['a Greek letter', 'D\u0391I', 'DAI'],
    ['an Armenian letter', '\u054dSDT', 'USDT'],
    ['a digit', 'L1NK', 'LINK'],
    ['wide letters and an accent', '\uff35\uff33\uff24\u0106', 'USDC'],
  ])('is noticed if it uses %s', (_, symbol, of) => {
    expect(imitated({ ...MINE, symbol }, 1, 'ETH')).toBe(of);
  });

  test('does not make verified tokens look like each other', () => {
    for (const [chainId, tokens] of Object.entries(VERIFIED)) {
      for (const { symbol } of tokens) {
        expect(imitated({ ...MINE, symbol }, Number(chainId), 'ETH')).toBe(symbol);
      }
    }
  });

  test('is never a verified one', () => {
    for (const token of VERIFIED[56] ?? []) expect(imitated(token, 56, 'BNB')).toBeUndefined();
  });
});

const text = (value: string) => encodeAbiParameters([{ type: 'string' }], [value]);
const number = (value: bigint) => encodeAbiParameters([{ type: 'uint256' }], [value]);
/** What the contract that asks many others at once would answer. */
const together = (...answers: (Hex | null)[]) =>
  encodeFunctionResult({
    abi: multicall3Abi,
    functionName: 'aggregate3',
    result: answers.map((answer) => ({ success: answer !== null, returnData: answer ?? '0x' })),
  });

describe('asking a contract what token it is', () => {
  const look = async (...answers: (Hex | null)[]) =>
    lookUpToken(await askServer({ eth_call: together(...answers) }), MINE.address.toLowerCase());

  test('works', async () => {
    const answers = [text('MINE'), text('My token'), number(9n), number(5n)];
    expect(await look(...answers)).toEqual(MINE);
  });

  test('works for old tokens that answer with 32 bytes, and for ones without a name', async () => {
    const old = toHex('MKR', { size: 32 });
    expect(await look(old, null, number(18n), number(5n))).toMatchObject({
      symbol: 'MKR',
      name: 'MKR',
    });
  });

  test('cleans what it says', async () => {
    const answers = [
      text('\u202eCDSU\u0000\u200b  x'),
      text('A'.repeat(500)),
      number(6n),
      number(1n),
    ];
    const { symbol, name } = await look(...answers);
    expect(symbol).toBe('CDSU x');
    expect(name).toBe('A'.repeat(40));
  });

  test.each<[string, (Hex | null)[]]>([
    ['no symbol', [null, text('x'), number(6n), number(1n)]],
    ['an empty symbol', [text(''), text('x'), number(6n), number(1n)]],
    ['no decimals', [text('X'), text('x'), null, number(1n)]],
    ['200 decimals', [text('X'), text('x'), number(200n), number(1n)]],
    ['no supply', [text('X'), text('x'), number(6n), null]],
    ['nothing', ['0x', '0x', '0x', '0x']],
  ])('refuses one with %s', async (_, answers) => {
    await expect(look(...answers)).rejects.toThrow(/no token at this address/);
  });
});

describe('balances', () => {
  const tokens: Address[] = [MINE.address, ACCOUNT];
  const native = { eth_getBalance: '0xde0b6b3a7640000' };

  test('come in one request, and one token that is silent does not hide the others', async () => {
    const ask = await askServer({ ...native, eth_call: together(number(7n), null) });
    expect(await getBalances(ask, ACCOUNT, tokens)).toEqual({
      native: 10n ** 18n,
      tokens: [7n, null],
    });
    expect(server.requests.filter((method) => method === 'eth_call')).toHaveLength(1);
  });

  test('work on networks without the contract that asks many at once', async () => {
    const ask = await askServer({
      ...native,
      eth_call: ([{ to }]: [{ to: string }]) =>
        to === MINE.address ? number(7n) : to === ACCOUNT ? error(3, 'execution reverted') : '0x',
    });
    expect((await getBalances(ask, ACCOUNT, tokens)).tokens).toEqual([7n, null]);
  });

  test('are only asked for the tokens in the list', async () => {
    const ask = await askServer(native);
    expect((await getBalances(ask, ACCOUNT, [])).tokens).toEqual([]);
    expect(server.requests).not.toContain('eth_call');
  });

  test('are never guessed from an answer with the wrong number of results', async () => {
    const ask = await askServer({ ...native, eth_call: together(number(7n)) });
    await expect(getBalances(ask, ACCOUNT, tokens)).rejects.toThrow(/useful answer/);
  });

  test('cannot be claimed by something that is not a number', async () => {
    const ask = await askServer({ ...native, eth_call: together(text('lots'), '0x01') });
    const { tokens: amounts } = await getBalances(ask, ACCOUNT, tokens);
    // The first 32 bytes of a text are a number too, so only the second one is noticed.
    expect(amounts[1]).toBeNull();
  });
});
