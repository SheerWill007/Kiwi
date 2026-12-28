import type { Address, Hex } from '@kiwi-wallet/shared-types';

import type { Ask } from './connections.ts';
import { NetworkError, ServerProblem } from './errors.ts';
import { readBytes, readNumber, readObject, readQuantity } from './read.ts';

export type RefusalReason = 'fee' | 'funds' | 'other';

/** `unknown` if no server said clearly whether it took the transaction. It may be on its way. */
export type Outcome =
  | { readonly status: 'sent' }
  | { readonly status: 'unknown' }
  | { readonly status: 'refused'; readonly reason: RefusalReason };

/** Sends a signed transaction to the network. Sending it twice does no harm, because it is the same one. */
export async function broadcast(ask: Ask, raw: Hex, hash: Hex): Promise<Outcome> {
  try {
    await ask('eth_sendRawTransaction', [raw], (answer) => {
      // Another hash would mean that the server sent something else, or did not send this.
      if (readBytes(answer).toLowerCase() !== hash) throw new ServerProblem('nonsense');
    });
    return { status: 'sent' };
  } catch (error) {
    if (!(error instanceof NetworkError)) throw error;
    const said = error.problems.map((problem) => problem.said);
    if (
      said.some((text) =>
        /already known|known transaction|already exists|already imported/.test(text),
      )
    ) {
      return { status: 'sent' };
    }
    const isRefused =
      error.problems.length > 0 && error.problems.every(({ kind }) => kind === 'refused');
    // A used number can also mean that this very transaction is already in a block.
    if (!isRefused || said.some((text) => /nonce too low|nonce is too low/.test(text))) {
      return { status: 'unknown' };
    }
    return { status: 'refused', reason: reasonOf(said.join(' ')) };
  }
}

function reasonOf(said: string): RefusalReason {
  if (/insufficient funds|insufficient balance/.test(said)) return 'funds';
  return /underpriced|fee too low|gas price too low|below|less than block base fee/.test(said)
    ? 'fee'
    : 'other';
}

export type Progress =
  | { readonly status: 'waiting' }
  /** No server knows it. It has to be sent again. */
  | { readonly status: 'missing' }
  | {
      readonly status: 'confirmed' | 'failed';
      readonly block: number;
      /** What was really paid, in the smallest units. */
      readonly fee: bigint;
    }
  /** Another transaction with the same number was faster. */
  | { readonly status: 'replaced' };

interface Followed {
  readonly hash: Hex;
  readonly from: Address;
  readonly nonce: number;
}

/** After this many blocks, a server that lags behind the others knows about a transaction too. */
const SETTLED = 5;

/** Finds out what became of a transaction. */
export async function checkProgress(ask: Ask, { hash, from, nonce }: Followed): Promise<Progress> {
  const receipt = await ask('eth_getTransactionReceipt', [hash], (answer) =>
    answer === null ? null : readReceipt(answer, hash),
  ).catch(ifUnanswered(null));
  if (receipt) return receipt;

  const used = await ask('eth_getTransactionCount', [from, 'latest'], readNumber);
  if (used <= nonce) {
    const isKnown = await ask('eth_getTransactionByHash', [hash], (answer) => {
      // Not every server has heard of it, so this asks the next one too.
      if (answer === null) throw new ServerProblem('refused');
      return readObject(answer)['hash'] !== undefined;
    }).catch(ifUnanswered(false));
    return { status: isKnown ? 'waiting' : 'missing' };
  }

  // Its number is used. Either the first server has no receipt yet, or something else was faster.
  const late = await ask('eth_getTransactionReceipt', [hash], (answer) => {
    if (answer === null) throw new ServerProblem('refused');
    return readReceipt(answer, hash);
  }).catch(ifUnanswered(null));
  if (late) return late;
  const latest = await ask('eth_blockNumber', [], readNumber);
  const settled = `0x${Math.max(0, latest - SETTLED).toString(16)}`;
  const usedBefore = await ask('eth_getTransactionCount', [from, settled], readNumber);
  return { status: usedBefore > nonce ? 'replaced' : 'waiting' };
}

function readReceipt(answer: unknown, hash: Hex): Progress {
  const receipt = readObject(answer);
  if (readBytes(receipt['transactionHash']).toLowerCase() !== hash) {
    throw new ServerProblem('nonsense');
  }
  const gas =
    readQuantity(receipt['gasUsed']) * readQuantity(receipt['effectiveGasPrice'] ?? '0x0');
  return {
    status: readQuantity(receipt['status']) === 1n ? 'confirmed' : 'failed',
    block: readNumber(receipt['blockNumber']),
    fee: gas + readQuantity(receipt['l1Fee'] ?? '0x0'),
  };
}

/** Servers without an answer are no reason to give up on a transaction. */
const ifUnanswered =
  <T>(otherwise: T) =>
  (error: unknown): T => {
    if (error instanceof NetworkError && error.problems.every(({ kind }) => kind === 'refused')) {
      return otherwise;
    }
    throw error;
  };
