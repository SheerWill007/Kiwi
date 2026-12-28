import type { Address, Hex } from '@kiwi-wallet/shared-types';
import { decodeFunctionResult, encodeFunctionData, multicall3Abi } from 'viem';

import type { Ask } from './connections.ts';
import { Reverted } from './errors.ts';
import { readBytes } from './read.ts';

export interface Call<T> {
  readonly to: Address;
  readonly data: Hex;
  /** Turns the answer into a value. If it throws, the answer counts as missing. */
  readonly read: (answer: Hex) => T;
}

/** At the same address on every built-in network and on most others. */
export const MULTICALL: Address = '0xcA11bde05977b3631167028862bE2a173976CA11';

/**
 * Asks several contracts something in a single request, so that all answers are from the same block. What a
 * contract does not answer, or not in a way that makes sense, is `null`.
 */
export async function readContracts<T>(ask: Ask, calls: readonly Call<T>[]): Promise<(T | null)[]> {
  if (calls.length === 0) return [];
  const data = encodeFunctionData({
    abi: multicall3Abi,
    functionName: 'aggregate3',
    args: [calls.map((call) => ({ target: call.to, allowFailure: true, callData: call.data }))],
  });
  const answers = await ask('eth_call', [{ to: MULTICALL, data }, 'latest'], (answer) => {
    const bytes = readBytes(answer);
    if (bytes === '0x') return undefined;
    const results = decodeFunctionResult({
      abi: multicall3Abi,
      functionName: 'aggregate3',
      data: bytes,
    });
    if (results.length !== calls.length) throw new TypeError('An answer is missing.');
    return results.map(({ success, returnData }) => (success ? returnData : undefined));
  });
  const found = answers ?? (await Promise.all(calls.map((call) => readOne(ask, call))));
  return calls.map(({ read }, at) => attempt(read, found[at]));
}

/** For networks without that contract. */
async function readOne(ask: Ask, { to, data }: Call<unknown>): Promise<Hex | undefined> {
  try {
    return await ask('eth_call', [{ to, data }, 'latest'], readBytes);
  } catch (error) {
    if (error instanceof Reverted) return undefined;
    throw error;
  }
}

function attempt<T>(read: (answer: Hex) => T, answer: Hex | undefined): T | null {
  // An address without a contract answers with nothing.
  if (answer === undefined || answer === '0x') return null;
  try {
    return read(answer);
  } catch {
    return null;
  }
}
