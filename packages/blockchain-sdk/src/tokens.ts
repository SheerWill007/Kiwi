import type { Address, Hex } from '@kiwi-wallet/shared-types';
import {
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  hexToString,
  isAddress,
  multicall3Abi,
} from 'viem';

import type { Ask } from './connections.ts';
import { type Call, MULTICALL, readContracts } from './contracts.ts';
import { TransferError } from './errors.ts';
import { readQuantity } from './read.ts';
import { VERIFIED } from './token-list.ts';

/** An ERC-20 token. */
export interface Token {
  readonly address: Address;
  readonly symbol: string;
  readonly name: string;
  readonly decimals: number;
}

export interface TokenView extends Token {
  /** Whether it is on Kiwi's own list. Anybody can make a token with any name. */
  readonly isVerified: boolean;
  readonly isHidden: boolean;
}

/** A token that is not on Kiwi's own list. */
export const asUnverified = (token: Token): TokenView => ({
  ...token,
  isVerified: false,
  isHidden: false,
});

/** What the user changed about the tokens of one network. */
interface NetworkTokens {
  readonly added: readonly Token[];
  readonly hidden: readonly Address[];
}

/** By chain ID. The functions here take it and return a changed copy. */
export type TokenSettings = Readonly<Record<string, NetworkTokens>>;

const NONE: NetworkTokens = { added: [], hidden: [] };
const MAX_ADDED = 100;
export const MAX_SYMBOL = 11;
export const MAX_NAME = 40;
/** No real token has more, and larger numbers would make the display useless. */
export const MAX_DECIMALS = 36;

export function listTokens(settings: TokenSettings, chainId: number): TokenView[] {
  const { added, hidden } = settings[String(chainId)] ?? NONE;
  const view = (token: Token, isVerified: boolean) => ({
    ...token,
    isVerified,
    isHidden: hidden.includes(token.address),
  });
  return [
    ...(VERIFIED[chainId] ?? []).map((token) => view(token, true)),
    ...added.map((token) => view(token, false)),
  ];
}

export function findToken(settings: TokenSettings, chainId: number, address: string): TokenView {
  const token = listTokens(settings, chainId).find((one) => isSame(one.address, address));
  if (!token) throw new TransferError('token', 'This token is not in your list.');
  return token;
}

export function addToken(settings: TokenSettings, chainId: number, token: Token): TokenSettings {
  if (listTokens(settings, chainId).some(({ address }) => isSame(address, token.address))) {
    return hideToken(settings, chainId, token.address, false);
  }
  const { added, hidden } = settings[String(chainId)] ?? NONE;
  if (added.length >= MAX_ADDED) {
    throw new TransferError('token', `You can add ${String(MAX_ADDED)} tokens per network.`);
  }
  return { ...settings, [String(chainId)]: { hidden, added: [...added, token] } };
}

/** Hides a token or shows it again. This does not change what the account owns. */
export function hideToken(
  settings: TokenSettings,
  chainId: number,
  token: string,
  isHidden: boolean,
): TokenSettings {
  const { address } = findToken(settings, chainId, token);
  const { added, hidden } = settings[String(chainId)] ?? NONE;
  const others = hidden.filter((one) => one !== address);
  return {
    ...settings,
    [String(chainId)]: { added, hidden: isHidden ? [...others, address] : others },
  };
}

/** Reads settings that were stored earlier. */
export function readTokenSettings(value: unknown): TokenSettings {
  let settings: TokenSettings = {};
  for (const [id, stored] of Object.entries(asObject(value))) {
    const chainId = Number(id);
    const { added, hidden } = asObject(stored);
    for (const item of asList(added)) settings = addToken(settings, chainId, readToken(item));
    for (const address of asList(hidden)) {
      const isKnown = listTokens(settings, chainId).some((token) => token.address === address);
      if (isKnown) settings = hideToken(settings, chainId, address as string, true);
    }
  }
  return settings;
}

export function readToken(value: unknown): Token {
  const { address, symbol, name, decimals } = asObject(value);
  if (typeof address !== 'string' || typeof symbol !== 'string' || typeof name !== 'string') {
    throw unreadable();
  }
  if (!isAddress(address) || !isDecimals(decimals)) throw unreadable();
  return { address: getAddress(address), symbol, name, decimals };
}

/**
 * Asks a contract what kind of token it is. Whoever made it can answer anything, so the texts are cleaned, and
 * the token never counts as verified.
 */
export async function lookUpToken(ask: Ask, input: string): Promise<Token> {
  const text = input.trim();
  if (!isAddress(text, { strict: false })) {
    throw new TransferError('token', 'This is not the address of a token. It starts with 0x.');
  }
  const address = getAddress(text);
  const [symbol, name, decimals, supply] = await readContracts<string | number | bigint>(ask, [
    { to: address, data: encode('symbol'), read: (answer) => readText(answer, MAX_SYMBOL) },
    { to: address, data: encode('name'), read: (answer) => readText(answer, MAX_NAME) },
    { to: address, data: encode('decimals'), read: (answer) => decode('decimals', answer) },
    { to: address, data: encode('totalSupply'), read: (answer) => decode('totalSupply', answer) },
  ]);
  const isToken = typeof symbol === 'string' && symbol !== '' && typeof supply === 'bigint';
  if (!isToken || !isDecimals(decimals)) {
    throw new TransferError('token', 'There is no token at this address on this network.');
  }
  return { address, symbol, name: typeof name === 'string' && name ? name : symbol, decimals };
}

/**
 * Digits, signs, and Cyrillic, Greek and Armenian letters that look like a Latin one. They are written as codes,
 * because nobody could tell them apart here.
 */
const LOOKALIKES = new Map(
  Object.entries({
    a: '\u0430\u03b1',
    b: '\u0432\u03b2',
    c: '\u0441\u03f2\u00a2\u20b5',
    d: '\u0501',
    e: '\u0435\u03b5',
    h: '\u043d\u03b7',
    i: 'l1\u0456\u03b9',
    j: '\u0458',
    k: '\u043a\u03ba',
    m: '\u043c\u03bc',
    n: '\u03bd',
    o: '0\u043e\u03bf\u0585',
    p: '\u0440\u03c1',
    q: '\u051b',
    s: '5$\u0455',
    t: '\u0442\u03c4\u20ae',
    u: '\u057d\u03c5',
    w: '\u051d\u03c9',
    x: '\u0445\u03c7',
    y: '\u0443',
    z: '\u03b6',
  }).flatMap(([latin, others]) => Array.from(others, (other) => [other, latin] as const)),
);

/** What is left of a name if only its looks count. */
const looksOf = (text: string): string =>
  Array.from(text.normalize('NFKD').toLowerCase(), (letter) => LOOKALIKES.get(letter) ?? letter)
    .join('')
    .replace(/[^\p{L}\p{N}]/gu, '');

/** The verified token, or the currency of the network, that a token seems to imitate. */
export function imitated(token: Token, chainId: number, currency: string): string | undefined {
  const real = VERIFIED[chainId] ?? [];
  if (real.some(({ address }) => address === token.address)) return undefined;
  return [currency, ...real.map(({ symbol }) => symbol)].find(
    (symbol) => looksOf(symbol) === looksOf(token.symbol),
  );
}

export interface Balances {
  readonly native: bigint;
  /** In the order of the tokens. `null` if a token does not say. */
  readonly tokens: readonly (bigint | null)[];
}

export async function getBalances(
  ask: Ask,
  account: Address,
  tokens: readonly Address[],
): Promise<Balances> {
  const calls = tokens.map((to): Call<bigint> => ({
    to,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
    read: (data) => decodeFunctionResult({ abi: erc20Abi, functionName: 'balanceOf', data }),
  }));
  const [native, amounts] = await Promise.all([
    ask('eth_getBalance', [account, 'latest'], readQuantity),
    readContracts(ask, calls),
  ]);
  return { native, tokens: amounts };
}

/** What several accounts own in the currency of the network, in one request. */
export async function getNativeBalances(
  ask: Ask,
  accounts: readonly Address[],
): Promise<(bigint | null)[]> {
  return readContracts(
    ask,
    accounts.map((account): Call<bigint> => ({
      to: MULTICALL,
      data: encodeFunctionData({
        abi: multicall3Abi,
        functionName: 'getEthBalance',
        args: [account],
      }),
      read: (data) =>
        decodeFunctionResult({ abi: multicall3Abi, functionName: 'getEthBalance', data }),
    })),
  );
}

type Question = 'symbol' | 'name' | 'decimals' | 'totalSupply';
const encode = (functionName: Question) => encodeFunctionData({ abi: erc20Abi, functionName });
const decode = (functionName: Question, data: Hex) =>
  decodeFunctionResult({ abi: erc20Abi, functionName, data });

/** Some old tokens answer with 32 bytes instead of a text. */
function readText(answer: Hex, most: number): string {
  return cleanText(
    answer.length === 66 ? hexToString(answer) : String(decode('name', answer)),
    most,
  );
}

/**
 * Characters that are invisible or reverse the text around them have no place in a name. Line breaks become spaces, so
 * that the words around them stay apart.
 */
export function cleanText(text: string, most: number): string {
  const clean = text.replace(/\s/g, ' ').replace(/\p{C}/gu, '').replace(/ +/g, ' ').trim();
  return Array.from(clean).slice(0, most).join('');
}

const isDecimals = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_DECIMALS;

const isSame = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

const unreadable = () => new TypeError('These token settings cannot be read.');

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw unreadable();
  return value as Record<string, unknown>;
}

function asList(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw unreadable();
  return value;
}
