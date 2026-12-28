import type { Hex, Transaction } from '@kiwi-wallet/shared-types';
import { hexToBytes } from '@noble/hashes/utils.js';
import { getAddress, isAddress, serializeTransaction } from 'viem';

import type { Bytes } from './bytes.ts';
import { WalletError } from './errors.ts';

export interface Signature {
  readonly r: Hex;
  readonly s: Hex;
  readonly yParity: 0 | 1;
}

/** Above this, the `v` of a legacy signature (chain ID * 2 + 36) is no longer an exact number. */
const MAX_CHAIN_ID = Math.floor((Number.MAX_SAFE_INTEGER - 36) / 2);
const MAX_UINT64 = 2n ** 64n - 1n;
const MAX_UINT256 = 2n ** 256n - 1n;

type Check = (value: unknown) => boolean;

const isAmount: Check = (value) => typeof value === 'bigint' && value >= 0n && value <= MAX_UINT256;

/** Refuses an address with capital letters that do not match its checksum: it has a typing mistake. */
const isAccount: Check = (value) => typeof value === 'string' && isAddress(value);

const COMMON: [string, Check][] = [
  ['type', (value) => typeof value === 'string'],
  ['chainId', (value) => Number.isInteger(value) && isBetween(value as number, 1, MAX_CHAIN_ID)],
  ['from', isAccount],
  ['to', (value) => value === null || isAccount(value)],
  ['nonce', (value) => Number.isSafeInteger(value) && (value as number) >= 0],
  ['gas', (value) => typeof value === 'bigint' && value > 0n && value <= MAX_UINT64],
  ['value', isAmount],
  ['data', (value) => typeof value === 'string' && /^0x(?:[0-9a-f]{2})*$/i.test(value)],
];

const FIELDS = new Map<unknown, Map<string, Check>>([
  ['eip1559', new Map([...COMMON, ['maxFeePerGas', isAmount], ['maxPriorityFeePerGas', isAmount]])],
  ['legacy', new Map([...COMMON, ['gasPrice', isAmount]])],
]);

const isBetween = (value: number, low: number, high: number) => value >= low && value <= high;

const invalid = (reason: string) =>
  new WalletError('transaction', `Invalid transaction: ${reason}`);

/**
 * Copies a transaction and checks the copy, so nothing can change it between the check and the
 * signature. Every field must be there and valid, and there may be no others. An unknown field could
 * turn it into something the user was not shown, such as an EIP-7702 delegation.
 */
export function parseTransaction(input: Transaction): Transaction {
  const copy: Transaction = { ...input };
  const fields = FIELDS.get(copy.type);
  if (!fields) throw invalid('this type is not supported.');

  const values = new Map<string, unknown>(Object.entries(copy));
  if ([...values.keys()].some((name) => !fields.has(name))) throw invalid('unknown field.');
  for (const [name, isValid] of fields) {
    if (!isValid(values.get(name))) throw invalid(`${name} is missing or wrong.`);
  }

  if (copy.type === 'eip1559' && copy.maxPriorityFeePerGas > copy.maxFeePerGas) {
    throw invalid('the priority fee is higher than the maximum fee.');
  }
  if (copy.to === null && copy.data === '0x') {
    throw invalid('it has no recipient, and no contract to create.');
  }
  return Object.freeze({
    ...copy,
    from: getAddress(copy.from),
    to: copy.to === null ? null : getAddress(copy.to),
  });
}

/** The bytes to sign, or with a signature, the bytes to broadcast. */
export function encodeTransaction(transaction: Transaction, signature?: Signature): Bytes {
  if (signature && transaction.type === 'legacy') {
    const { r, s, yParity } = signature;
    // viem combines this `v` with the chain ID, as EIP-155 requires.
    const legacySignature = { r, s, v: yParity === 0 ? 27n : 28n };
    return toBytes(serializeTransaction(transaction, legacySignature));
  }
  return toBytes(serializeTransaction(transaction, signature));
}

const toBytes = (hex: Hex): Bytes => hexToBytes(hex.slice(2));
