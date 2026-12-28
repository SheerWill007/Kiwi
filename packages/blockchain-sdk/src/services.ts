import type { Address, ApiSchemas, Hex } from '@kiwi-wallet/shared-types';
import { getAddress, isAddress } from 'viem';

import { ServerProblem, ServicesError } from './errors.ts';
import { readList, readObject } from './read.ts';
import { askServices, listenTo, type RequestOptions, type ServicesRequest } from './request.ts';
import { checkServerAddress } from './server-address.ts';
import { type Challenge, type Purpose, readChallenge } from './sign-in.ts';
import { cleanText, MAX_DECIMALS, MAX_NAME, MAX_SYMBOL, type Token } from './tokens.ts';
import { VERIFIED } from './token-list.ts';

// The optional server of Kiwi: prices, incoming payments, approvals, and a place for encrypted settings. The wallet
// creates, signs and sends without it. Whoever runs the server can answer anything, so everything here is checked, and
// nothing from there can change what gets signed.

/** A proof that an account is the user's own. It opens only what belongs to this account on this server. */
export interface ServicesSession {
  readonly token: string;
  /** Milliseconds since 1970. */
  readonly expiresAt: number;
}

export interface NetworkStatus {
  readonly chainId: number;
  /** Since when no payment is missing, in milliseconds since 1970. `null` if the server has not looked yet. */
  readonly completeSince: number | null;
}

/** What one unit is worth in US dollars, as a decimal number. The names are from `priceKey`. */
export type Prices = Readonly<Record<string, string>>;

/** A token as the server describes it. Whether it is verified is decided here, never there. */
export interface ServedToken extends Token {
  readonly isVerified: boolean;
}

/** A payment that the server has found on the blockchain. */
export interface Payment {
  readonly chainId: number;
  /** `null` if a contract paid, because then the network does not say which transaction it was. */
  readonly hash: Hex | null;
  readonly block: number;
  /** Milliseconds since 1970. */
  readonly time: number;
  readonly sender: Address | null;
  readonly recipient: Address | null;
  /** `null` for the currency of the network. */
  readonly token: ServedToken | null;
  /** A whole number in the smallest unit. */
  readonly amount: string;
}

export interface Payments {
  /** The newest first. */
  readonly payments: readonly Payment[];
  /** Asks for older ones. `null` if there are none. */
  readonly next: string | null;
  /** Since when the server has looked after this account. */
  readonly since: number;
}

export interface Approval {
  readonly chainId: number;
  readonly token: ServedToken;
  readonly spender: Address;
  readonly amount: string;
  readonly isUnlimited: boolean;
  readonly approvedAt: number;
}

export interface Approvals {
  readonly approvals: readonly Approval[];
  readonly unreachable: readonly number[];
  readonly since: number;
}

export interface Holding {
  readonly chainId: number;
  readonly token: Address | null;
  readonly symbol: string;
  readonly decimals: number;
  readonly amount: string;
  /** In US dollars, or `null` if the price is not known. */
  readonly usd: string | null;
}

export interface Portfolio {
  readonly holdings: readonly Holding[];
  readonly totalUsd: string;
  readonly isComplete: boolean;
  readonly unreachable: readonly number[];
}

export interface ListedToken extends ServedToken {
  /** The list that has it, or `null` for Kiwi's own. */
  readonly list: string | null;
}

export type NotificationChoice = ApiSchemas['Notifications'];

/**
 * Something has happened. It does not say what, so the wallet asks for that as always. `notify` says whether the user
 * wants to be told.
 */
export type News =
  | { readonly kind: 'ready' | 'everything' }
  | {
      readonly kind: 'transfers' | 'approvals' | 'transaction';
      readonly chainId: number;
      readonly notify: boolean;
    };

const BASE = 'api/v1';
const MAX_LIST_NAME = 40;

const offline = () =>
  new ServicesError(
    'services-offline',
    'This server does not answer. The rest of Kiwi works without it.',
  );

/** Checks the address that somebody typed. It is a server and nothing more, because it is part of what they sign. */
export function checkServicesAddress(input: string): string {
  const address = checkServerAddress(input);
  const { pathname, search, origin } = new URL(address);
  if (pathname !== '/' || search !== '') {
    throw new ServicesError('services-refused', `Leave out everything after ${origin}`);
  }
  return address;
}

export const priceKey = (chainId: number, token: string | null): string =>
  `${String(chainId)}:${token ?? ''}`;

export class Services {
  readonly #server: string;
  readonly #options: RequestOptions;

  constructor(server: string, options: RequestOptions = {}) {
    this.#server = server;
    this.#options = options;
  }

  /** The networks that this server looks after. Also shows whether it is a server of Kiwi at all. */
  networks(): Promise<NetworkStatus[]> {
    return this.#ask({ method: 'GET' }, 'networks', (value) =>
      readList(value['networks'], readObject).map(({ chainId, completeSince }) => ({
        chainId: readId(chainId),
        completeSince:
          completeSince === null || completeSince === undefined ? null : readTime(completeSince),
      })),
    );
  }

  prices(): Promise<Prices> {
    return this.#ask({ method: 'GET' }, 'prices', (value) =>
      Object.fromEntries(
        readList(value['prices'], readObject).map(({ chainId, token, usd }) => [
          priceKey(readId(chainId), readOptional(token, readAddress)),
          readDecimal(usd),
        ]),
      ),
    );
  }

  findTokens(chainId: number, text: string): Promise<ListedToken[]> {
    const query = new URLSearchParams({ chainId: String(chainId), text });
    return this.#ask({ method: 'GET' }, `tokens?${query.toString()}`, (value) =>
      readList(value['tokens'], readObject).flatMap((item) => {
        const token = readServedToken(item, chainId);
        const list = readOptional(item['list'], (name) => cleanText(readText(name), MAX_LIST_NAME));
        return token.symbol === '' ? [] : [{ ...token, list }];
      }),
    );
  }

  challenge(): Promise<Challenge> {
    return this.#ask({ method: 'POST' }, 'auth/challenges', readChallenge);
  }

  signIn(
    address: Address,
    purpose: Purpose,
    { nonce }: Challenge,
    signature: Hex,
  ): Promise<ServicesSession> {
    const body: ApiSchemas['SignIn'] = { address, purpose, nonce, signature };
    return this.#ask({ method: 'POST', body }, 'auth/sessions', ({ token, expiresAt }) => {
      if (typeof token !== 'string' || !/^[\w-]{20,200}$/.test(token)) throw nonsense();
      return { token, expiresAt: readTime(expiresAt) };
    });
  }

  /** Deletes everything that the server knows about the account of this session. */
  leave({ token }: ServicesSession): Promise<null> {
    return this.#ask({ method: 'DELETE', token }, 'me', nothing);
  }

  signOut({ token }: ServicesSession): Promise<null> {
    return this.#ask({ method: 'DELETE', token }, 'auth/sessions/current', nothing);
  }

  payments({ token }: ServicesSession, chainId: number, before?: string): Promise<Payments> {
    const query = new URLSearchParams({ chainId: String(chainId), ...(before ? { before } : {}) });
    return this.#ask(
      { method: 'GET', token },
      `account/transfers?${query.toString()}`,
      (value) => ({
        payments: readList(value['transfers'], (item) => readPayment(readObject(item), chainId)),
        next: readOptional(value['next'], readText),
        since: readTime(value['since']),
      }),
    );
  }

  approvals({ token }: ServicesSession): Promise<Approvals> {
    return this.#ask({ method: 'GET', token }, 'account/approvals', (value) => ({
      approvals: readList(value['approvals'], readObject).map((item) => {
        const chainId = readId(item['chainId']);
        return {
          chainId,
          token: readServedToken(readObject(item['token']), chainId),
          spender: readAddress(item['spender']),
          amount: readAmount(item['amount']),
          isUnlimited: item['isUnlimited'] === true,
          approvedAt: readTime(item['approvedAt']),
        };
      }),
      unreachable: readList(value['unreachable'], readId),
      since: readTime(value['since']),
    }));
  }

  portfolio({ token }: ServicesSession): Promise<Portfolio> {
    return this.#ask({ method: 'GET', token }, 'account/portfolio', (value) => ({
      holdings: readList(value['holdings'], readObject).map(readHolding),
      totalUsd: readDecimal(value['totalUsd']),
      isComplete: value['isComplete'] === true,
      unreachable: readList(value['unreachable'], readId),
    }));
  }

  /** Lets the server watch a transaction, so that there is news even if no window is open. */
  follow({ token }: ServicesSession, chainId: number, hash: Hex): Promise<null> {
    const body: ApiSchemas['Sent'] = { chainId, hash };
    return this.#ask({ method: 'POST', token, body }, 'account/transactions', nothing);
  }

  /** Gets news about an account until the returned function is called. `onEnd` says that there will be no more. */
  listen({ token }: ServicesSession, onNews: (news: News) => void, onEnd: () => void): () => void {
    return listenTo(
      `${this.#server.replace(/^http/, 'ws')}${BASE}/live`,
      {
        hello: JSON.stringify({ token }),
        onMessage: (text) => {
          const news = readNews(text);
          if (news) onNews(news);
        },
        onEnd,
      },
      this.#options,
    );
  }

  notifications({ token }: ServicesSession): Promise<NotificationChoice> {
    return this.#ask({ method: 'GET', token }, 'account/notifications', (value) => ({
      incoming: value['incoming'] === true,
      finished: value['finished'] === true,
      approvals: value['approvals'] === true,
    }));
  }

  setNotifications({ token }: ServicesSession, choice: NotificationChoice): Promise<null> {
    return this.#ask({ method: 'PUT', token, body: choice }, 'account/notifications', nothing);
  }

  /** The encrypted names and settings, or `null` if there are none yet. */
  async metadata({
    token,
  }: ServicesSession): Promise<{ version: number; contents: string } | null> {
    try {
      return await this.#ask({ method: 'GET', token }, 'metadata', ({ version, contents }) => {
        if (typeof contents !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(contents)) throw nonsense();
        return { version: readId(version), contents };
      });
    } catch (error) {
      if (error instanceof Missing) return null;
      throw error;
    }
  }

  /** Stores a new version, unless another device was faster. */
  setMetadata({ token }: ServicesSession, basedOn: number, contents: string): Promise<number> {
    const body: ApiSchemas['NewMetadata'] = { basedOn, contents };
    return this.#ask({ method: 'PUT', token, body }, 'metadata', ({ version }) => readId(version));
  }

  async #ask<T>(
    request: ServicesRequest,
    path: string,
    read: (value: Record<string, unknown>) => T,
  ): Promise<T> {
    try {
      const { status, value } = await askServices(
        `${this.#server}${BASE}/${path}`,
        request,
        this.#options,
      );
      if (status === 204) return read({});
      if (status >= 200 && status < 300 && value) return read(value);
      throw problemWith(status);
    } catch (error) {
      if (error instanceof ServerProblem) throw offline();
      throw error;
    }
  }
}

/** There is nothing yet. That is no problem. */
class Missing extends Error {}

function problemWith(status: number): Error {
  switch (status) {
    case 401:
      return new ServicesError('services-signed-out', 'The server wants a new sign-in.');
    case 404:
      return new Missing();
    case 409:
      return new ServicesError('services-conflict', 'Another device was faster. Please try again.');
    case 429:
      return new ServicesError('services-busy', 'Too many requests. Wait a minute.');
    default:
      return status >= 400 && status < 500
        ? new ServicesError('services-refused', 'The server did not accept this.')
        : offline();
  }
}

// ---- Turning answers into values

const nonsense = () => new ServerProblem('nonsense');
const nothing = () => null;

function readText(value: unknown): string {
  if (typeof value !== 'string' || value.length > 200) throw nonsense();
  return value;
}

function readOptional<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value === undefined || value === null ? null : read(value);
}

function readId(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) throw nonsense();
  return value as number;
}

function readTime(value: unknown): number {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) throw nonsense();
  return time;
}

function readAddress(value: unknown): Address {
  if (typeof value !== 'string' || !isAddress(value, { strict: false })) throw nonsense();
  return getAddress(value);
}

function readAmount(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{1,78}$/.test(value)) throw nonsense();
  return value;
}

function readDecimal(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{1,60}(?:\.\d{1,18})?$/.test(value)) throw nonsense();
  return value;
}

/** What cannot be read is left out. A newer server may send news that this version of Kiwi does not know. */
function readNews(text: string): News | undefined {
  try {
    const { kind, chainId, notify } = readObject(JSON.parse(text));
    if (kind === 'ready' || kind === 'everything') return { kind };
    if (kind !== 'transfers' && kind !== 'approvals' && kind !== 'transaction') return undefined;
    return { kind, chainId: readId(chainId), notify: notify === true };
  } catch {
    return undefined;
  }
}

/** A verified token looks as it does on Kiwi's own list, whatever the server says about it. */
function readServedToken(item: Record<string, unknown>, chainId: number): ServedToken {
  const address = readAddress(item['address']);
  const known = VERIFIED[chainId]?.find((token) => token.address === address);
  if (known) return { ...known, isVerified: true };
  const { symbol, name, decimals } = item;
  if (
    !Number.isInteger(decimals) ||
    (decimals as number) < 0 ||
    (decimals as number) > MAX_DECIMALS
  ) {
    throw nonsense();
  }
  return {
    address,
    symbol: cleanText(readText(symbol), MAX_SYMBOL),
    name: cleanText(readText(name), MAX_NAME),
    decimals: decimals as number,
    isVerified: false,
  };
}

function readPayment(item: Record<string, unknown>, chainId: number): Payment {
  const { transaction, block } = item;
  if (readId(item['chainId']) !== chainId) throw nonsense();
  const hash = readOptional(transaction, (value) => {
    if (typeof value !== 'string' || !/^0x[0-9a-f]{64}$/.test(value)) throw nonsense();
    return value as Hex;
  });
  return {
    chainId,
    hash,
    block: readId(block),
    time: readTime(item['time']),
    sender: readOptional(item['sender'], readAddress),
    recipient: readOptional(item['recipient'], readAddress),
    token: readOptional(item['token'], (token) => readServedToken(readObject(token), chainId)),
    amount: readAmount(item['amount']),
  };
}

function readHolding(item: Record<string, unknown>): Holding {
  const chainId = readId(item['chainId']);
  const token = readOptional(item['token'], readAddress);
  const known = VERIFIED[chainId]?.find(({ address }) => address === token);
  // The server only counts tokens on Kiwi's own list, and currencies.
  if (token !== null && !known) throw nonsense();
  return {
    chainId,
    token,
    symbol: known?.symbol ?? cleanText(readText(item['symbol']), MAX_SYMBOL),
    decimals: known?.decimals ?? 18,
    amount: readAmount(item['amount']),
    usd: readOptional(item['usd'], readDecimal),
  };
}
