import type { Address } from '@kiwi-wallet/shared-types';

import { type Channel, seal } from './channel.ts';
import type { Needs } from './incoming.ts';
import type { Outgoing } from './relay.ts';

/** What the user has allowed an app, as the app gets to hear it. */
export interface Agreement {
  readonly account: Address;
  /** The networks that the app may use. */
  readonly chainIds: readonly number[];
  /** What the app cannot do without. An app ends the connection if the wallet does not repeat this. */
  readonly needs: Pick<Needs, 'methods' | 'events'>;
}

/** How a wallet introduces itself. */
export interface WalletName {
  readonly name: string;
  readonly description: string;
  readonly url: string;
  readonly icons: readonly string[];
}

export type Reply =
  | { readonly result: unknown }
  | { readonly error: { readonly code: number; readonly message: string } };

/** What Kiwi answers, if the user says yes. It refuses everything else, whatever an app believes to have. */
export const METHODS = [
  'eth_sendTransaction',
  'eth_signTypedData_v4',
  'personal_sign',
  'wallet_addEthereumChain',
  'wallet_switchEthereumChain',
] as const;
const EVENTS = ['accountsChanged', 'chainChanged'];

const RELAY = { protocol: 'irn' };
const MINUTES = 5 * 60;
const DAY = 24 * 60 * 60;

/** The number for each kind of message, and how long the relay keeps it for an app that is away. */
const KINDS = {
  acceptance: { tag: 1101, ttl: MINUTES },
  settlement: { tag: 1102, ttl: MINUTES },
  change: { tag: 1104, ttl: DAY },
  extension: { tag: 1106, ttl: DAY },
  answer: { tag: 1109, ttl: MINUTES },
  event: { tag: 1110, ttl: MINUTES },
  goodbye: { tag: 1112, ttl: DAY },
  goodbyeSeen: { tag: 1113, ttl: DAY },
  pong: { tag: 1115, ttl: DAY },
  /** The user has said no. */
  refusal: { tag: 1120, ttl: MINUTES },
  /** Kiwi has said no by itself. */
  automaticRefusal: { tag: 1121, ttl: MINUTES },
} as const;

const pack = (channel: Channel, kind: keyof typeof KINDS, content: object): Outgoing => ({
  topic: channel.topic,
  message: seal(channel, { jsonrpc: '2.0', ...content }),
  ...KINDS[kind],
});

const toChain = (chainId: number) => `eip155:${String(chainId)}`;

function toNamespaces({ account, chainIds, needs }: Agreement) {
  const chains = chainIds.map(toChain);
  return {
    eip155: {
      chains,
      accounts: chains.map((chain) => `${chain}:${account}`),
      methods: [...new Set([...METHODS, ...needs.methods])],
      events: [...new Set([...EVENTS, ...needs.events])],
    },
  };
}

const toSeconds = (time: number) => Math.floor(time / 1000);

/** Says yes to an app, on the line where it has asked. `publicKey` is the wallet's half of the new line. */
export const acceptProposal = (asked: Channel, id: number, publicKey: string): Outgoing =>
  pack(asked, 'acceptance', { id, result: { relay: RELAY, responderPublicKey: publicKey } });

export const refuseProposal = (
  asked: Channel,
  id: number,
  error: { readonly code: number; readonly message: string },
  isAutomatic: boolean,
): Outgoing => pack(asked, isAutomatic ? 'automaticRefusal' : 'refusal', { id, error });

/** The first message on the new line: what the user has allowed. */
export const settle = (
  channel: Channel,
  id: number,
  {
    publicKey,
    wallet,
    agreement,
    expiresAt,
  }: {
    readonly publicKey: string;
    readonly wallet: WalletName;
    readonly agreement: Agreement;
    /** Milliseconds since 1970. */
    readonly expiresAt: number;
  },
): Outgoing =>
  pack(channel, 'settlement', {
    id,
    method: 'wc_sessionSettle',
    params: {
      relay: RELAY,
      controller: { publicKey, metadata: wallet },
      namespaces: toNamespaces(agreement),
      expiry: toSeconds(expiresAt),
    },
  });

/** The user has changed what the app may see or use. */
export const change = (channel: Channel, id: number, agreement: Agreement): Outgoing =>
  pack(channel, 'change', {
    id,
    method: 'wc_sessionUpdate',
    params: { namespaces: toNamespaces(agreement) },
  });

/** Tells an app about another account, as a wallet inside a website would. Not every app looks at `change`. */
export const tellAccount = (
  channel: Channel,
  id: number,
  account: Address,
  chainId: number,
): Outgoing =>
  pack(channel, 'event', {
    id,
    method: 'wc_sessionEvent',
    params: { event: { name: 'accountsChanged', data: [account] }, chainId: toChain(chainId) },
  });

/** The connection lasts longer. */
export const extend = (channel: Channel, id: number, expiresAt: number): Outgoing =>
  pack(channel, 'extension', {
    id,
    method: 'wc_sessionExtend',
    params: { expiry: toSeconds(expiresAt) },
  });

export const answer = (channel: Channel, id: number, reply: Reply): Outgoing =>
  pack(channel, 'answer', { id, ...reply });

export const pong = (channel: Channel, id: number): Outgoing =>
  pack(channel, 'pong', { id, result: true });

export const goodbye = (channel: Channel, id: number): Outgoing =>
  pack(channel, 'goodbye', {
    id,
    method: 'wc_sessionDelete',
    params: { code: 6000, message: 'User disconnected.' },
  });

export const goodbyeSeen = (channel: Channel, id: number): Outgoing =>
  pack(channel, 'goodbyeSeen', { id, result: true });
