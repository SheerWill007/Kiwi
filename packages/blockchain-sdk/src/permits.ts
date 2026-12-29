import { type Address } from '@kiwi-wallet/shared-types';
import { getAddress, isAddress } from 'viem';

import type { Grant } from './effects.ts';

/** The part of typed data that says what it is about. wallet-core has checked it. */
interface Data {
  readonly primaryType: string;
  readonly domain: Readonly<Record<string, unknown>>;
  readonly message: Readonly<Record<string, unknown>>;
}

/**
 * Reads the kinds of typed data that let somebody spend a token, although nothing is sent and nothing is paid. They
 * are as dangerous as a transaction that does the same. `undefined` means that Kiwi does not know this kind, which is
 * not the same as harmless.
 */
export function readPermit({ primaryType, domain, message }: Data): Grant[] | undefined {
  try {
    if (primaryType === 'Permit') return [readTokenPermit(domain, message)];
    if (PERMIT2.has(primaryType)) return readPermit2(message);
  } catch {
    // It has the name of one of these, but not its contents.
  }
  return undefined;
}

/** EIP-2612, and what DAI had before that. The token itself checks the signature. */
function readTokenPermit(domain: Data['domain'], message: Data['message']): Grant {
  const token = toAddress(domain['verifyingContract']);
  const spender = toAddress(message['spender']);
  if ('allowed' in message) {
    return { kind: 'token', token, spender, amount: message['allowed'] === true ? MOST : 0n };
  }
  return { kind: 'token', token, spender, amount: toAmount(message['value']) };
}

/** Permit2, a contract that many apps share. Tokens can be taken once, or again and again until a certain time. */
const PERMIT2 = new Set([
  'PermitSingle',
  'PermitBatch',
  'PermitTransferFrom',
  'PermitBatchTransferFrom',
  'PermitWitnessTransferFrom',
  'PermitBatchWitnessTransferFrom',
]);

function readPermit2(message: Data['message']): Grant[] {
  const spender = toAddress(message['spender']);
  const permitted = message['details'] ?? message['permitted'];
  return [permitted].flat().map((item): Grant => {
    const { token, amount } = item as Record<string, unknown>;
    return { kind: 'token', token: toAddress(token), spender, amount: toAmount(amount) };
  });
}

const MOST = 2n ** 256n - 1n;

function toAddress(value: unknown): Address {
  if (typeof value !== 'string' || !isAddress(value)) throw new TypeError('No address.');
  return getAddress(value);
}

function toAmount(value: unknown): bigint {
  if (typeof value !== 'string' && typeof value !== 'number') throw new TypeError('No amount.');
  return BigInt(value);
}
