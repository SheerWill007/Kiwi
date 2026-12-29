import type { Ask } from './connections.ts';

/**
 * What websites may read through Kiwi, because their code expects a wallet to pass it on. All of it is public, and
 * nothing here changes anything. Methods that need a server to remember something are missing on purpose: the next
 * question could go to another one.
 */
const READS: ReadonlySet<string> = new Set([
  'eth_blobBaseFee',
  'eth_blockNumber',
  'eth_call',
  'eth_createAccessList',
  'eth_estimateGas',
  'eth_feeHistory',
  'eth_gasPrice',
  'eth_getBalance',
  'eth_getBlockByHash',
  'eth_getBlockByNumber',
  'eth_getBlockReceipts',
  'eth_getBlockTransactionCountByHash',
  'eth_getBlockTransactionCountByNumber',
  'eth_getCode',
  'eth_getLogs',
  'eth_getProof',
  'eth_getStorageAt',
  'eth_getTransactionByBlockHashAndIndex',
  'eth_getTransactionByBlockNumberAndIndex',
  'eth_getTransactionByHash',
  'eth_getTransactionCount',
  'eth_getTransactionReceipt',
  'eth_maxPriorityFeePerGas',
]);

export const isRead = (method: string): boolean => READS.has(method);

/** Passes a question of a website on, and the answer back as it is. Kiwi itself never uses such an answer. */
export function readFor(ask: Ask, method: string, params: readonly unknown[]): Promise<unknown> {
  if (!isRead(method)) throw new TypeError('Websites may not ask this.');
  return ask(method, params, (answer) => answer);
}
