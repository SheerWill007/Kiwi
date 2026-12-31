import type { Address, ApiSchemas, Hex } from '@kiwi-wallet/shared-types';
import { getAddress, isAddress } from 'viem';

import { ServerProblem, ServicesError } from './errors.ts';
import { type OwnWords, readWords } from './nft-metadata.ts';
import { MAX_COLLECTION_NAME, type Nft, type NftPlace, readNftId } from './nfts.ts';
import { readList, readObject } from './read.ts';
import {
  askServices,
  listenTo,
  loadFile,
  type RequestOptions,
  type ServicesRequest,
} from './request.ts';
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

/** An NFT in the words of whoever made it. Whether it is the user's own, only its contract knows. */
export interface ServedNft extends Nft, OwnWords {
  /** Whether somebody vouches for the collection, according to the server. */
  readonly isKnown: boolean;
  readonly hasPicture: boolean;
}

export interface NftPage {
  readonly nfts: readonly ServedNft[];
  /** Asks for the next ones. `null` if there are none. */
  readonly next: string | null;
  /** Whether this is from now, and not what the server still knows from earlier. */
  readonly isCurrent: boolean;
}

/** What one of the user's devices has stored for the others. Only the wallet can read it. */
export interface DeviceList {
  readonly device: string;
  readonly version: number;
  readonly contents: string;
  /** When it was stored, in milliseconds since 1970. */
  readonly updatedAt: number;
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
/** The server draws them with at most this many pixels on a side. */
const MAX_SIDE = 640;
const MAX_PICTURE = 500_000;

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

  /** What the account owns there, as far as the server knows. `null` if this server does not look for NFTs. */
  async nfts({ token }: ServicesSession, chainId: number, page?: string): Promise<NftPage | null> {
    const query = new URLSearchParams({ chainId: String(chainId), ...(page ? { page } : {}) });
    const path = `account/nfts?${query.toString()}`;
    return ifThere(
      this.#ask({ method: 'GET', token }, path, (value) => ({
        nfts: readList(value['nfts'], (item) => readServedNft(readObject(item))),
        next: readOptional(value['next'], (next) => readText(next, 500)),
        isCurrent: value['isCurrent'] === true,
      })),
    );
  }

  /** The picture of an NFT as a JPEG, drawn again by the server. `null` if there is none. */
  async nftPicture(
    { token }: ServicesSession,
    chainId: number,
    { contract, id }: NftPlace,
    isLarge: boolean,
  ): Promise<Uint8Array<ArrayBuffer> | null> {
    const path = `account/nfts/${String(chainId)}/${contract}/${id}/picture?isLarge=${String(isLarge)}`;
    return ifThere(
      this.#try(async () => {
        const address = `${this.#server}${BASE}/${path}`;
        const { status, file } = await loadFile(address, token, MAX_PICTURE, this.#options);
        if (status !== 200) throw problemWith(status);
        if (!isPicture(file)) throw nonsense();
        return file;
      }),
    );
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
  metadata({ token }: ServicesSession): Promise<{ version: number; contents: string } | null> {
    return ifThere(
      this.#ask({ method: 'GET', token }, 'metadata', ({ version, contents }) => ({
        version: readId(version),
        contents: readSealed(contents),
      })),
    );
  }

  /** Stores a new version, unless another device was faster. */
  setMetadata({ token }: ServicesSession, basedOn: number, contents: string): Promise<number> {
    const body: ApiSchemas['NewMetadata'] = { basedOn, contents };
    return this.#ask({ method: 'PUT', token, body }, 'metadata', ({ version }) => readId(version));
  }

  /** The encrypted connections of every device. `null` if this server is too old for them. */
  connectedDapps({ token }: ServicesSession): Promise<DeviceList[] | null> {
    return ifThere(
      this.#ask({ method: 'GET', token }, 'connected-dapps', (value) =>
        readList(value['lists'], readObject).map(({ device, version, contents, updatedAt }) => ({
          device: readDevice(device),
          version: readId(version),
          contents: readSealed(contents),
          updatedAt: readTime(updatedAt),
        })),
      ),
    );
  }

  /** Stores the list of one device, unless there is a newer one. */
  setConnectedDapps(
    { token }: ServicesSession,
    device: string,
    basedOn: number,
    contents: string,
  ): Promise<number> {
    const body: ApiSchemas['NewDeviceList'] = { basedOn, contents };
    return this.#ask({ method: 'PUT', token, body }, `connected-dapps/${device}`, ({ version }) =>
      readId(version),
    );
  }

  deleteConnectedDapps({ token }: ServicesSession, device: string): Promise<null> {
    return this.#ask({ method: 'DELETE', token }, `connected-dapps/${device}`, nothing);
  }

  #ask<T>(
    request: ServicesRequest,
    path: string,
    read: (value: Record<string, unknown>) => T,
  ): Promise<T> {
    return this.#try(async () => {
      const { status, value } = await askServices(
        `${this.#server}${BASE}/${path}`,
        request,
        this.#options,
      );
      if (status === 204) return read({});
      if (status >= 200 && status < 300 && value) return read(value);
      throw problemWith(status);
    });
  }

  /** Whatever is wrong with the server, the user hears that it does not answer. */
  async #try<T>(ask: () => Promise<T>): Promise<T> {
    try {
      return await ask();
    } catch (error) {
      if (error instanceof ServerProblem) throw offline();
      throw error;
    }
  }
}

/** There is nothing yet. That is no problem. */
class Missing extends Error {}

async function ifThere<T>(answer: Promise<T>): Promise<T | null> {
  try {
    return await answer;
  } catch (error) {
    if (error instanceof Missing) return null;
    throw error;
  }
}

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

function readText(value: unknown, most = 200): string {
  if (typeof value !== 'string' || value.length > most) throw nonsense();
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

/** What the wallet has encrypted, in hexadecimal. */
function readSealed(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(value)) throw nonsense();
  return value;
}

function readDevice(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) {
    throw nonsense();
  }
  return value;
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

/** The server has cleaned the texts. Kiwi does not rely on that. */
function readServedNft(item: Record<string, unknown>): ServedNft {
  const { id, standard, collection } = item;
  if (standard !== 'erc721' && standard !== 'erc1155') throw nonsense();
  if (typeof id !== 'string' || !/^\d{1,78}$/.test(id)) throw nonsense();
  return {
    contract: readAddress(item['contract']),
    id: readNftId(id),
    standard,
    collection: cleanText(readText(collection), MAX_COLLECTION_NAME),
    ...readWords(item),
    isKnown: item['isKnown'] === true,
    hasPicture: item['hasPicture'] === true,
  };
}

/** Whether a file begins and ends like a JPEG of a sensible size. Everything else could be more than a picture. */
function isPicture(file: Uint8Array): boolean {
  const [width, height] = sizeOf(file);
  return (
    file[0] === 0xff &&
    file[1] === 0xd8 &&
    file.at(-2) === 0xff &&
    file.at(-1) === 0xd9 &&
    [width, height].every((side) => side >= 1 && side <= MAX_SIDE)
  );
}

/**
 * How many pixels a JPEG claims to have: a small file can make a browser reserve room for billions. After the first two
 * bytes there are parts, each with FF, a kind, and its length. The one that begins the picture has the size in it.
 */
function sizeOf(file: Uint8Array): readonly [width: number, height: number] {
  const read = (at: number) => (file[at] ?? 0) * 256 + (file[at + 1] ?? 0);
  for (let at = 2; file[at] === 0xff && at < file.length; at += 2 + read(at + 2)) {
    const kind = file[at + 1] ?? 0;
    if (kind >= 0xc0 && kind <= 0xc2) return [read(at + 7), read(at + 5)];
  }
  return [0, 0];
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
