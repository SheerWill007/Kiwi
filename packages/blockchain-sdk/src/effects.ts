import type { Address, Hex, Transaction } from '@kiwi-wallet/shared-types';
import { decodeAbiParameters, encodeFunctionData, erc20Abi } from 'viem';

import { type Meaning, meaningOf } from './calls.ts';
import type { Ask } from './connections.ts';
import { type Log, toAddress, TRANSFER, type Trial, tryOut, wouldFail } from './simulation.ts';

/** What an account has more or less after a transaction. The fee is not part of it. */
export interface Change {
  /** `null` for the currency of the network. */
  readonly token: Address | null;
  /** Negative if it leaves. */
  readonly amount: bigint;
}

/** An NFT that moves. */
export interface Item {
  readonly collection: Address;
  readonly id: bigint;
  /** Always 1 for a unique one. */
  readonly amount: bigint;
  readonly isIncoming: boolean;
}

/** Somebody who may take something later. */
export type Grant =
  | {
      readonly kind: 'token';
      readonly token: Address;
      readonly spender: Address;
      readonly amount: bigint;
    }
  | {
      readonly kind: 'item';
      readonly token: Address;
      readonly spender: Address;
      readonly id: bigint;
    }
  /** Everything in a collection, now and later. */
  | { readonly kind: 'all'; readonly token: Address; readonly spender: Address };

/** What a transaction would do to an account. */
export interface Effects {
  readonly changes: readonly Change[];
  readonly items: readonly Item[];
  readonly grants: readonly Grant[];
}

/** Nobody owns that much of any token. Some tokens store large numbers in fewer bits, so that one counts as well. */
export const isUnlimited = (amount: bigint): boolean =>
  amount >= 2n ** 128n - 1n || amount === 2n ** 96n - 1n;

/** Approval(address,address,uint256) */
const APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
/** ApprovalForAll(address,address,bool) */
const APPROVAL_FOR_ALL = '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31';
/**
 * Permit2 spends tokens for others, and many apps share it. Whoever has allowed it to spend a token decides there who
 * else may, with a transaction or with a signature that somebody hands in:
 * Approval(address,address,address,uint160,uint48) and Permit(address,address,address,uint160,uint48,uint48)
 */
const SHARED_APPROVAL = '0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b';
const SHARED_PERMIT = '0xc6a377bfc4eb120024a8ac08eef205be16b817020812c73223e81d1bdb9708ec';
/** TransferSingle(address,address,address,uint256,uint256) */
const TRANSFER_SINGLE = '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62';
/** TransferBatch(address,address,address,uint256[],uint256[]) */
const TRANSFER_BATCH = '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb';

/** Where some networks report their own currency as if it were a token (EIP-7708). */
const NATIVE_EVENTS = '0xfffffffffffffffffffffffffffffffffffffffe';

/**
 * A contract that exists only while a transaction is tried out. It answers with what its caller owns in the currency of
 * the network: CALLER BALANCE RETURNDATASIZE MSTORE PUSH1 32 RETURNDATASIZE RETURN. Nothing has returned any data yet,
 * so the size of it is a zero that every network knows.
 */
const PROBE: Address = '0x6b69776900000000000000000000000000000001';
const PROBE_CODE = '0x33313d5260203df3';

/**
 * Tries a transaction without sending it, and compares what the account has before and after. That covers everything
 * that a contract does on the way, whatever the transaction says about itself. `null` means that no server of this
 * network can do it.
 *
 * `listed` are the tokens that the user knows. Their balances are compared as well. For all others there are only the
 * events, which a dishonest token can make up, but never for another token.
 */
export async function findEffects(
  ask: Ask,
  transaction: Transaction,
  listed: readonly Address[],
): Promise<Effects | null> {
  const { from } = transaction;
  const look = [
    { from, to: PROBE, data: '0x' as const },
    ...listed.map((to) => ({
      from,
      to,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [from] }),
    })),
  ];
  const extra = { [PROBE]: { code: PROBE_CODE } } as const;
  const trials = await tryOut(ask, [...look, transaction, ...look], extra);
  const trial = trials?.[look.length];
  if (!trials || !trial) return null;
  if (!trial.hasWorked) throw wouldFail();

  const compared = new Map<Address | null, bigint>();
  [null, ...listed].forEach((token, at) => {
    const had = readBalance(trials[at]);
    const has = readBalance(trials[look.length + 1 + at]);
    if (had !== undefined && has !== undefined) compared.set(token, has - had);
  });
  return summarize(transaction, trial.logs, compared);
}

/**
 * What a transaction says about itself. This is all there is if nobody can try it out, and a contract could do anything
 * else on the way.
 */
export function statedEffects(transaction: Transaction): Effects {
  const { from, value } = transaction;
  const meaning = meaningOf(transaction);
  const grants = grantsOf(transaction);
  // Whoever sends something to themselves still has it afterwards.
  if ('recipient' in meaning && meaning.recipient === from)
    return { changes: [], items: [], grants };
  const changes: Change[] = value === 0n ? [] : [{ token: null, amount: -value }];
  if (meaning.kind === 'transfer' && meaning.token !== null) {
    changes.push({ token: meaning.token, amount: -meaning.amount });
  }
  if (meaning.kind !== 'transfer-item' || meaning.owner !== from)
    return { changes, items: [], grants };
  const { contract: collection, id, amount } = meaning;
  return { changes, items: [{ collection, id, amount, isIncoming: false }], grants };
}

/** What a transaction itself says about permissions. */
function grantsOf(transaction: Transaction): Grant[] {
  const meaning: Meaning = meaningOf(transaction);
  if (meaning.kind === 'approve' && meaning.amount > 0n) return [{ ...meaning, kind: 'token' }];
  if (meaning.kind === 'approve-all' && meaning.isAllowed) {
    const { token, spender } = meaning;
    return [{ kind: 'all', token, spender }];
  }
  return [];
}

/** Begins with the contract that keeps the permission, so that no other contract can take it out of the list. */
const keyOf = (contract: Address, ...details: readonly string[]) =>
  [contract, ...details].join(' ');

function summarize(
  transaction: Transaction,
  logs: readonly Log[],
  compared: ReadonlyMap<Address | null, bigint>,
): Effects {
  const { from: account, value } = transaction;
  // Without a comparison, at least what the transaction takes along is known.
  const changes = new Map<Address | null, bigint>([[null, -value], ...compared]);
  const items: Item[] = [];
  // Some tokens do not report permissions, so what the transaction says comes first. What a token reports counts more.
  const grants = new Map<string, Grant>(
    grantsOf(transaction).map((grant) => [keyOf(grant.token, grant.kind, grant.spender), grant]),
  );
  /** `undefined` if the account has nothing to do with it. */
  const directionOf = (sender: Hex, recipient: Hex): 'in' | 'out' | undefined => {
    const [from, to] = [toAddress(sender), toAddress(recipient)];
    if (from === to) return undefined;
    return to === account ? 'in' : from === account ? 'out' : undefined;
  };

  for (const { address, topics, data } of logs) {
    const [kind, first, second, third] = topics;
    if (!first || !second || address.toLowerCase() === NATIVE_EVENTS) continue;
    const isOwn = toAddress(first) === account;
    if (kind === TRANSFER) {
      const direction = directionOf(first, second);
      if (!direction) continue;
      const isIncoming = direction === 'in';
      if (third) {
        items.push({ collection: address, id: BigInt(third), amount: 1n, isIncoming });
      } else if (!compared.has(address)) {
        const amount = readAmount(data);
        changes.set(address, (changes.get(address) ?? 0n) + (isIncoming ? amount : -amount));
      }
    } else if (kind === APPROVAL && isOwn) {
      const [token, spender] = [address, toAddress(second)];
      const key = keyOf(token, 'token', spender);
      // The last one counts. If a permission for an item is taken back, it goes to nobody.
      if (third) {
        grants.set(keyOf(token, 'item', third), {
          kind: 'item',
          token,
          spender,
          id: BigInt(third),
        });
        // So the number in the transaction was an item, and not an amount.
        grants.delete(key);
      } else {
        grants.set(key, { kind: 'token', token, spender, amount: readAmount(data) });
      }
    } else if (third && isOwn && (kind === SHARED_APPROVAL || kind === SHARED_PERMIT)) {
      const [token, spender] = [toAddress(second), toAddress(third)];
      // Permit2 has copies, so every contract counts. One that makes this up can warn of too much, but not hide anything.
      const amount = readAmount(data);
      grants.set(keyOf(address, token, spender), { kind: 'token', token, spender, amount });
    } else if (kind === APPROVAL_FOR_ALL && isOwn) {
      const spender = toAddress(second);
      const key = keyOf(address, 'all', spender);
      if (readAmount(data) === 0n) grants.delete(key);
      else grants.set(key, { kind: 'all', token: address, spender });
    } else if (third && (kind === TRANSFER_SINGLE || kind === TRANSFER_BATCH)) {
      const direction = directionOf(second, third);
      if (!direction) continue;
      for (const [id, amount] of readItems(kind, data)) {
        items.push({ collection: address, id, amount, isIncoming: direction === 'in' });
      }
    }
  }
  return {
    changes: [...changes].flatMap(([token, amount]) => (amount === 0n ? [] : [{ token, amount }])),
    items,
    grants: [...grants.values()].filter((grant) =>
      grant.kind === 'token' ? grant.amount > 0n : BigInt(grant.spender) !== 0n,
    ),
  };
}

/** The items in an event of a collection where there can be several of the same (ERC-1155), and how many of each. */
function readItems(
  kind: typeof TRANSFER_SINGLE | typeof TRANSFER_BATCH,
  data: Hex,
): readonly (readonly [bigint, bigint])[] {
  try {
    if (kind === TRANSFER_SINGLE) {
      return [decodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], data)];
    }
    const lists = [{ type: 'uint256[]' }, { type: 'uint256[]' }] as const;
    const [ids, amounts] = decodeAbiParameters(lists, data);
    return ids.map((id, at) => [id, amounts[at] ?? 0n]);
  } catch {
    // This only pretends to be such an event.
    return [];
  }
}

/** The first number of an event. Anybody can make an event without one. */
const readAmount = (data: Hex): bigint => (data === '0x' ? 0n : BigInt(data.slice(0, 66)));

const readBalance = (trial: Trial | undefined): bigint | undefined =>
  trial?.hasWorked && trial.answer.length === 66 ? BigInt(trial.answer) : undefined;
