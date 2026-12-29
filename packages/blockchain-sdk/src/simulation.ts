import type { Address, Hex, Transaction } from '@kiwi-wallet/shared-types';
import { getAddress } from 'viem';

import type { Ask } from './connections.ts';
import { NetworkError, Reverted, TransferError } from './errors.ts';
import { readBytes, readList, readObject, readQuantity } from './read.ts';

/** What a contract reports while it runs. */
export interface Log {
  readonly address: Address;
  readonly topics: readonly Hex[];
  readonly data: Hex;
}

/** What came out of a call that was only tried. */
export interface Trial {
  readonly hasWorked: boolean;
  readonly answer: Hex;
  readonly logs: readonly Log[];
}

type Call = Pick<Transaction, 'from' | 'to' | 'data'> & Partial<Pick<Transaction, 'value' | 'gas'>>;

/** The event that every ERC-20 token has for a transfer: Transfer(address,address,uint256) */
export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export const wouldFail = () =>
  new TransferError('would-fail', 'This would fail, so Kiwi did not prepare it.');

const toQuantity = (amount: bigint) => `0x${amount.toString(16)}`;
const encode = ({ from, to, data, value, gas }: Call) => ({
  from,
  to,
  data,
  ...(value === undefined ? {} : { value: toQuantity(value) }),
  ...(gas === undefined ? {} : { gas: toQuantity(gas) }),
});

export const toAddress = (topic: Hex): Address => getAddress(`0x${topic.slice(-40)}`);

/**
 * Tries calls one after the other, each with what the ones before it have left behind, without sending anything.
 * `extra` are contracts that exist only meanwhile, by their address. `null` means that no server of this network can
 * do that.
 */
export async function tryOut(
  ask: Ask,
  calls: readonly Call[],
  extra: Readonly<Record<Address, { readonly code: Hex }>> = {},
): Promise<Trial[] | null> {
  try {
    return await ask(
      'eth_simulateV1',
      [{ blockStateCalls: [{ stateOverrides: extra, calls: calls.map(encode) }] }, 'latest'],
      (answer) => {
        const [block] = readList(answer, readObject);
        const trials = readList(block?.['calls'], readTrial);
        if (trials.length !== calls.length) throw new TypeError('An answer is missing.');
        return trials;
      },
    );
  } catch (error) {
    if (error instanceof Reverted) throw wouldFail();
    if (error instanceof NetworkError) return null;
    throw error;
  }
}

function readTrial(value: unknown): Trial {
  const { status, returnData, logs } = readObject(value);
  return {
    hasWorked: readQuantity(status) === 1n,
    answer: readBytes(returnData ?? '0x'),
    logs: readList(logs ?? [], (item) => {
      const { address, topics, data } = readObject(item);
      return {
        address: getAddress(readBytes(address)),
        topics: readList(topics, readBytes),
        data: readBytes(data),
      };
    }),
  };
}

/**
 * Tokens that move from one address to another. The currency of the network is not reliable here: some networks
 * report it like a token at 0xff…fe (EIP-7708), but not if somebody pays themselves, and others do not report it.
 */
interface Movement {
  readonly token: Address;
  readonly from: Address;
  readonly to: Address;
  readonly amount: bigint;
}

/**
 * Tries a transaction without sending it, and returns the tokens that would move. `null` means that this network
 * can only tell that it would not fail.
 */
export async function simulate(ask: Ask, transaction: Transaction): Promise<Movement[] | null> {
  const trials = await tryOut(ask, [transaction]);
  if (trials) {
    if (!trials[0]?.hasWorked) throw wouldFail();
    return trials[0].logs.flatMap(({ address, topics, data }): Movement[] => {
      const [kind, from, to, item] = topics;
      // Tokens for unique items have the same event with one more topic.
      if (kind !== TRANSFER || !from || !to || item) return [];
      return [
        { token: address, from: toAddress(from), to: toAddress(to), amount: readQuantity(data) },
      ];
    });
  }
  try {
    const answer = await ask('eth_call', [encode(transaction), 'latest'], readBytes);
    // Tokens answer with "true", or old ones with nothing. Some say "false" instead of failing.
    if (transaction.data !== '0x' && /^0x0+$/.test(answer)) throw wouldFail();
    return null;
  } catch (error) {
    if (error instanceof Reverted) throw wouldFail();
    throw error;
  }
}
