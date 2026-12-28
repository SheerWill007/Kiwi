import type { Address, Transaction } from '@kiwi-wallet/shared-types';
import { getAddress } from 'viem';

import type { Ask } from './connections.ts';
import { NetworkError, Reverted, TransferError } from './errors.ts';
import { readBytes, readList, readObject, readQuantity } from './read.ts';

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

/** The event that every ERC-20 token has for a transfer: Transfer(address,address,uint256) */
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

const fails = () =>
  new TransferError('would-fail', 'This transfer would fail, so Kiwi did not prepare it.');

/**
 * Tries a transaction without sending it, and returns the tokens that would move. `null` means that this network
 * can only tell that it would not fail.
 */
export async function simulate(ask: Ask, transaction: Transaction): Promise<Movement[] | null> {
  const { from, to, data } = transaction;
  const call = {
    from,
    to,
    data,
    value: `0x${transaction.value.toString(16)}`,
    gas: `0x${transaction.gas.toString(16)}`,
  };
  try {
    const { hasWorked, movements } = await ask(
      'eth_simulateV1',
      [{ blockStateCalls: [{ calls: [call] }] }, 'latest'],
      readSimulation,
    );
    if (!hasWorked) throw fails();
    return movements;
  } catch (error) {
    if (error instanceof Reverted) throw fails();
    if (!(error instanceof NetworkError)) throw error;
  }
  try {
    const answer = await ask('eth_call', [call, 'latest'], readBytes);
    // Tokens answer with "true", or old ones with nothing. Some say "false" instead of failing.
    if (data !== '0x' && /^0x0+$/.test(answer)) throw fails();
    return null;
  } catch (error) {
    if (error instanceof Reverted) throw fails();
    throw error;
  }
}

function readSimulation(answer: unknown): { hasWorked: boolean; movements: Movement[] } {
  const [block] = readList(answer, readObject);
  const [result] = readList(block?.['calls'], readObject);
  const status = readQuantity(result?.['status']);
  const movements = readList(result?.['logs'] ?? [], readObject).flatMap((log): Movement[] => {
    const topics = readList(log['topics'], readBytes);
    // Tokens for unique items have the same event with one more topic.
    if (topics[0] !== TRANSFER || topics.length !== 3) return [];
    return [
      {
        token: getAddress(readBytes(log['address'])),
        from: getAddress(`0x${topics[1]?.slice(-40) ?? ''}`),
        to: getAddress(`0x${topics[2]?.slice(-40) ?? ''}`),
        amount: readQuantity(log['data']),
      },
    ];
  });
  return { hasWorked: status === 1n, movements };
}
