import { isKey } from './channel.ts';
import { asObject } from './encoding.ts';

/** What an app wants before it knows anything about the user. All of it is its own words. */
export interface Proposal {
  readonly id: number;
  /** The public half of the app's secret for the new line. */
  readonly publicKey: string;
  readonly name: string;
  /** Where it says that it is at home. */
  readonly url: string;
  /** All networks that it can use, as in CAIP-2. Some may not be for Ethereum accounts. */
  readonly chains: readonly string[];
  readonly needs: Needs;
  /** Milliseconds since 1970. */
  readonly expiresAt: number;
}

/** What an app cannot do without. */
export interface Needs {
  /** Networks as in CAIP-2, such as `eip155:1` for Ethereum. */
  readonly chains: readonly string[];
  readonly methods: readonly string[];
  readonly events: readonly string[];
}

/** Everything that an app can say. */
export type Incoming =
  /** `undefined` if nobody could answer that. */
  | {
      readonly kind: 'proposal';
      readonly id: number;
      readonly proposal: Proposal | undefined;
    }
  /** The same question that a website asks its wallet. */
  | {
      readonly kind: 'request';
      readonly id: number;
      readonly method: string;
      readonly params: unknown;
      /** The network that it is about. `undefined` if it is none for Ethereum accounts. */
      readonly chainId: number | undefined;
      /** Milliseconds since 1970. */
      readonly expiresAt: number;
    }
  | { readonly kind: 'ping'; readonly id: number }
  /** The app has ended the connection. */
  | { readonly kind: 'goodbye'; readonly id: number }
  /** The app did not accept something that this wallet has told it. */
  | { readonly kind: 'refusal'; readonly id: number }
  /** Something that only the wallet decides, or that Kiwi does not know. */
  | { readonly kind: 'unknown'; readonly id: number }
  /** Nobody has to do anything. */
  | { readonly kind: 'nothing' };

const MINUTE = 60_000;
/** Apps wait this long if they say nothing else, and the relay keeps their questions as long. */
const USUAL = 5 * MINUTE;
/** No question may wait longer. */
const LONGEST = 7 * 24 * 60 * MINUTE;
/** More than any app needs. */
const MOST = 200;
const MAX_WORD = 100;
const MAX_NAME = 300;

/** Reads what was in an envelope. The app can have put anything into it. */
export function readIncoming(content: Record<string, unknown>, now: number): Incoming {
  const { id, method, params, error } = content;
  if (typeof id !== 'number' || !Number.isSafeInteger(id)) return { kind: 'nothing' };
  if (method === undefined)
    return error === undefined ? { kind: 'nothing' } : { kind: 'refusal', id };
  const fields = asObject(params) ?? {};
  switch (method) {
    case 'wc_sessionPropose':
      return { kind: 'proposal', id, proposal: readProposal(id, fields, now) };
    case 'wc_sessionRequest':
      return readRequest(id, fields, now);
    case 'wc_sessionPing':
    case 'wc_pairingPing':
      return { kind: 'ping', id };
    case 'wc_sessionDelete':
      return { kind: 'goodbye', id };
    // The first one connects and signs in with one question. Apps that ask it also ask to connect as usual, and that is
    // enough. The second one is about the line on which an app has asked, and that is used only once anyway.
    case 'wc_sessionAuthenticate':
    case 'wc_pairingDelete':
      return { kind: 'nothing' };
    default:
      return { kind: 'unknown', id };
  }
}

function readProposal(
  id: number,
  { proposer, requiredNamespaces, optionalNamespaces, expiryTimestamp }: Record<string, unknown>,
  now: number,
): Proposal | undefined {
  const { publicKey, metadata } = asObject(proposer) ?? {};
  const { name, url } = asObject(metadata) ?? {};
  const needs = readNamespaces(requiredNamespaces);
  const wishes = readNamespaces(optionalNamespaces);
  if (!isKey(publicKey) || !needs || !wishes) return undefined;
  return {
    id,
    publicKey,
    name: typeof name === 'string' ? name.slice(0, MAX_NAME) : '',
    url: typeof url === 'string' ? url.slice(0, MAX_NAME) : '',
    chains: [...new Set([...needs.chains, ...wishes.chains])],
    needs,
    expiresAt: readExpiry(expiryTimestamp, now),
  };
}

const NOTHING: Needs = { chains: [], methods: [], events: [] };

/**
 * What an app wants, sorted by families of networks. A key is a family with a list of networks, or a single network.
 * `undefined` if this is not what the protocol describes.
 */
function readNamespaces(value: unknown): Needs | undefined {
  if (value === undefined || value === null) return NOTHING;
  const families = Object.entries(asObject(value) ?? {});
  if (asObject(value) === undefined || families.length > MOST) return undefined;
  const found: Needs[] = [];
  for (const [family, fields] of families) {
    const { chains, methods = [], events = [] } = asObject(fields) ?? {};
    const networks = family.includes(':') ? [family] : chains;
    if (!isWords(networks) || !isWords(methods) || !isWords(events)) return undefined;
    if (!networks.every((network) => NETWORK.test(network))) return undefined;
    found.push({ chains: networks, methods, events });
  }
  const all = (name: keyof Needs) => [...new Set(found.flatMap((one) => one[name]))];
  return { chains: all('chains'), methods: all('methods'), events: all('events') };
}

/** As in CAIP-2. */
const NETWORK = /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/;

const isWords = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= MOST &&
  value.every((word) => typeof word === 'string' && word.length <= MAX_WORD);

/** The number of a network for Ethereum accounts, written as in CAIP-2. */
export function readChain(chain: unknown): number | undefined {
  if (typeof chain !== 'string') return undefined;
  const chainId = Number(/^eip155:([1-9]\d{0,15})$/.exec(chain)?.[1]);
  return Number.isSafeInteger(chainId) ? chainId : undefined;
}

function readRequest(
  id: number,
  { request, chainId }: Record<string, unknown>,
  now: number,
): Incoming {
  const { method, params, expiryTimestamp } = asObject(request) ?? {};
  if (typeof method !== 'string') return { kind: 'unknown', id };
  const expiresAt = readExpiry(expiryTimestamp, now);
  return { kind: 'request', id, method, params, chainId: readChain(chainId), expiresAt };
}

const readExpiry = (seconds: unknown, now: number): number =>
  typeof seconds === 'number' && Number.isSafeInteger(seconds)
    ? Math.min(seconds * 1000, now + LONGEST)
    : now + USUAL;
