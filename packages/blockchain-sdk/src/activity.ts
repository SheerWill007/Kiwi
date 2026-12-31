import type { Address, Hex, Transaction } from '@kiwi-wallet/shared-types';
import { getAddress, isAddress } from 'viem';

import type { Progress, RefusalReason } from './broadcast.ts';
import type { Nft } from './nfts.ts';
import { readToken, type Token } from './tokens.ts';

export type SentStatus =
  /** Not in a block yet. */
  | 'pending'
  | 'confirmed'
  /** In a block, but it did not work. The fee is gone, the rest is not. */
  | 'failed'
  /** Another transaction with the same number took its place. */
  | 'replaced'
  /** The network did not take it, so nothing happened and nothing was paid. */
  | 'refused';

/** An NFT that a transaction was about, with the names that it had at that time. */
export type SentItem = Pick<Nft, 'contract' | 'id' | 'name' | 'collection'> & {
  readonly amount: string;
};

/** A collection that a permission was for, with the name that it had at that time. */
export interface SentCollection {
  readonly contract: Address;
  readonly name: string;
}

/** Something that Kiwi sent. Amounts are whole numbers in the smallest units, written as text. */
export interface Sent {
  readonly hash: Hex;
  readonly chainId: number;
  readonly from: Address;
  readonly nonce: number;
  /**
   * `send-item` sends an NFT. `approve` lets somebody spend a token or move NFTs, and `revoke` takes that back. `call`
   * is anything else that a contract does, and `create` makes a new one.
   */
  readonly kind: 'send' | 'send-item' | 'cancel' | 'revoke' | 'approve' | 'call' | 'create';
  /** Who gets it, not the contract of the token. For a permission, who may spend. Otherwise the contract. */
  readonly recipient: Address;
  /** `null` for the currency of the network. */
  readonly token: Token | null;
  readonly amount: string;
  /** Only if an NFT was sent, or if nobody may move it any longer. Then the recipient is nobody. */
  readonly item?: SentItem;
  /** Only for a permission to move everything in a collection. */
  readonly collection?: SentCollection;
  /** Milliseconds since 1970. */
  readonly sentAt: number;
  /** The approval it came from. A page that asks a second time gets the same transaction. */
  readonly approval: string;
  readonly status: SentStatus;
  readonly block?: number;
  /** What it cost, once that is known. */
  readonly fee?: string;
  readonly reason?: RefusalReason;
  /** The website that wanted this, as its origin. Absent if it was the user's own idea. */
  readonly site?: string;
  /** Whether only an app itself says that it is this website, because it is not in this browser. */
  readonly isClaimed?: true;
  /** Only while it is pending: to send it again, or to make another one that pays more. */
  readonly open?: { readonly raw: Hex; readonly transaction: PackedTransaction };
}

/** The newest first. The functions here take the list and return a changed copy. */
export type Activity = readonly Sent[];

/** Enough for years, and small enough to encrypt again after every change. */
const MAX_SENT = 200;

export function addSent(activity: Activity, sent: Sent): Activity {
  const all = [sent, ...activity];
  if (all.length <= MAX_SENT) return all;
  const oldest = all.findLastIndex(({ status }) => status !== 'pending');
  return all.filter((_, at) => at !== oldest);
}

const isSameNumber = (one: Sent, other: Sent) =>
  one.chainId === other.chainId && one.from === other.from && one.nonce === other.nonce;

/** What is settled no longer needs what it would take to send it again. */
const close = (sent: Sent, change: Partial<Sent>): Sent =>
  Object.fromEntries(
    Object.entries({ ...sent, ...change }).filter(([name]) => name !== 'open'),
  ) as unknown as Sent;

/** Notes what became of a transaction, and of the ones that wanted to take its place. */
export function settle(activity: Activity, hash: Hex, progress: Progress): Activity {
  const settled = activity.find((sent) => sent.hash === hash);
  if (!settled || progress.status === 'waiting' || progress.status === 'missing') return activity;
  if (progress.status === 'replaced') {
    return activity.map((sent) => (sent === settled ? close(sent, { status: 'replaced' }) : sent));
  }
  const { status, block, fee } = progress;
  return activity.map((sent) => {
    if (sent === settled) return close(sent, { status, block, fee: fee.toString() });
    const hasLost = sent.status === 'pending' && isSameNumber(sent, settled);
    return hasLost ? close(sent, { status: 'replaced' }) : sent;
  });
}

export const markRefused = (activity: Activity, hash: Hex, reason: RefusalReason): Activity =>
  activity.map((sent) =>
    sent.hash === hash && sent.status === 'pending'
      ? close(sent, { status: 'refused', reason })
      : sent,
  );

export const pendingOn = (activity: Activity, chainId: number): Sent[] =>
  activity.filter((sent) => sent.chainId === chainId && sent.status === 'pending');

/** The lowest number for a transaction that Kiwi has not used yet. */
export const nextNonce = (activity: Activity, chainId: number, from: Address): number =>
  Math.max(
    -1,
    ...pendingOn(activity, chainId)
      .filter((sent) => sent.from === from)
      .map(({ nonce }) => nonce),
  ) + 1;

/** Everybody the user has sent something to. Recipients that a website has chosen do not count as known. */
export const recipientsOf = (activity: Activity): Address[] => [
  ...new Set(
    activity
      .filter(({ kind, status, site }) => {
        const isSent = kind === 'send' || kind === 'send-item';
        return isSent && status === 'confirmed' && site === undefined;
      })
      .map(({ recipient }) => recipient),
  ),
];

/** Whom an account has allowed to move the NFTs of a whole collection. Whether that still holds, only the network knows. */
export const allowedIn = (
  activity: Activity,
  chainId: number,
  account: Address,
): { readonly contract: Address; readonly operator: Address }[] =>
  activity.flatMap(({ kind, collection, recipient, ...sent }) => {
    const isHere = sent.chainId === chainId && sent.from === account;
    return isHere && kind === 'approve' && collection
      ? [{ contract: collection.contract, operator: recipient }]
      : [];
  });

/** A transaction with its large numbers as text, because storage and messages only know small ones. */
export type PackedTransaction = Readonly<Record<string, string | number | null>>;

const AMOUNTS = ['gas', 'value', 'gasPrice', 'maxFeePerGas', 'maxPriorityFeePerGas'];

export const packTransaction = (transaction: Transaction): PackedTransaction =>
  Object.fromEntries(
    Object.entries(transaction).map(([name, value]: [string, string | number | bigint | null]) => [
      name,
      typeof value === 'bigint' ? value.toString() : value,
    ]),
  );

/** wallet-core checks every field again before it signs. */
export const unpackTransaction = (packed: PackedTransaction): Transaction =>
  Object.fromEntries(
    Object.entries(packed).map(([name, value]) => [
      name,
      AMOUNTS.includes(name) ? BigInt(value ?? 0) : value,
    ]),
  ) as unknown as Transaction;

const KINDS: readonly string[] = [
  'send',
  'send-item',
  'cancel',
  'revoke',
  'approve',
  'call',
  'create',
];
const STATUSES: readonly string[] = ['pending', 'confirmed', 'failed', 'replaced', 'refused'];

/** Reads a list that was stored earlier, and leaves out what cannot be read. */
export function readActivity(value: unknown): Activity {
  if (!Array.isArray(value)) throw new TypeError('This activity cannot be read.');
  return value.flatMap((item): Sent[] => {
    try {
      return [readSent(item as Sent)];
    } catch {
      return [];
    }
  });
}

function readSent(sent: Sent): Sent {
  const isValid =
    /^0x[0-9a-f]{64}$/.test(sent.hash) &&
    [sent.chainId, sent.nonce, sent.sentAt].every(Number.isSafeInteger) &&
    [sent.from, sent.recipient].every((address) => isAddress(address)) &&
    /^\d+$/.test(sent.amount) &&
    typeof sent.approval === 'string' &&
    ['string', 'undefined'].includes(typeof sent.site) &&
    [true, undefined].includes(sent.isClaimed) &&
    isAbout(sent) &&
    STATUSES.includes(sent.status) &&
    KINDS.includes(sent.kind);
  if (!isValid) throw new TypeError('This entry cannot be read.');
  return {
    ...sent,
    from: getAddress(sent.from),
    recipient: getAddress(sent.recipient),
    token: sent.token === null ? null : readToken(sent.token),
    ...(sent.item === undefined ? {} : { item: readSentItem(sent.item) }),
    ...(sent.collection === undefined ? {} : { collection: readCollection(sent.collection) }),
  };
}

/** Whether there are NFTs where they belong, and nowhere else. */
function isAbout({ kind, item, collection }: Sent): boolean {
  if (kind === 'send-item') return item !== undefined && collection === undefined;
  if (kind === 'revoke') return item === undefined || collection === undefined;
  return item === undefined && (kind === 'approve' || collection === undefined);
}

function readCollection({ contract, name }: SentCollection): SentCollection {
  if (!isAddress(contract) || typeof name !== 'string') {
    throw new TypeError('This entry cannot be read.');
  }
  return { contract: getAddress(contract), name };
}

function readSentItem({ contract, id, amount, name, collection }: SentItem): SentItem {
  const isValid =
    isAddress(contract) &&
    [id, amount].every((number) => /^\d{1,78}$/.test(number)) &&
    [name, collection].every((text) => typeof text === 'string');
  if (!isValid) throw new TypeError('This entry cannot be read.');
  return { contract: getAddress(contract), id, amount, name, collection };
}
