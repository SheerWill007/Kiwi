import type { Hex } from '@kiwi-wallet/shared-types';

import { ServerProblem } from './errors.ts';
import { isChainId } from './networks.ts';

// Turns answers from servers into values, and refuses everything else. A server that says something else is
// broken or dishonest, so the next one gets the question.

const nonsense = () => new ServerProblem('nonsense');

export function readQuantity(value: unknown): bigint {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{1,64}$/i.test(value)) throw nonsense();
  return BigInt(value);
}

export function readNumber(value: unknown): number {
  const quantity = Number(readQuantity(value));
  if (!Number.isSafeInteger(quantity)) throw nonsense();
  return quantity;
}

export function readChainId(value: unknown): number {
  const chainId = readNumber(value);
  if (!isChainId(chainId)) throw nonsense();
  return chainId;
}

export function readBytes(value: unknown): Hex {
  if (typeof value !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(value)) throw nonsense();
  return value as Hex;
}

export function readList<T>(value: unknown, read: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw nonsense();
  return value.map(read);
}

export function readObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw nonsense();
  return value as Record<string, unknown>;
}
