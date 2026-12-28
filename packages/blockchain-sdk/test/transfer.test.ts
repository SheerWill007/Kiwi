import type { Transaction } from '@kiwi-wallet/shared-types';
import { encodeFunctionData, erc20Abi } from 'viem';
import { describe, expect, test } from 'vitest';

import { describeTransaction } from '../src/transfer.ts';

const ALICE = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const CONTRACT = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const transaction = (change: Partial<Transaction>) =>
  ({
    type: 'eip1559',
    chainId: 1,
    from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
    to: CONTRACT,
    nonce: 0,
    gas: 60_000n,
    value: 0n,
    data: '0x',
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 0n,
    ...change,
  }) as Transaction;
const transfer = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [ALICE, 5n] });

// transfers.e2e.ts tests the rest on a real node.
describe('what a transaction does', () => {
  test('is read from the transaction', () => {
    expect(describeTransaction(transaction({ data: transfer }))).toEqual({
      kind: 'transfer',
      recipient: ALICE,
      token: CONTRACT,
      amount: 5n,
    });
    expect(describeTransaction(transaction({ to: ALICE, value: 7n }))).toEqual({
      kind: 'transfer',
      recipient: ALICE,
      token: null,
      amount: 7n,
    });
  });

  test('can be that somebody loses the permission to spend a token', () => {
    const data = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [ALICE, 0n] });
    expect(describeTransaction(transaction({ data }))).toEqual({
      kind: 'revoke',
      recipient: ALICE,
      token: CONTRACT,
      amount: 0n,
    });
  });

  test.each<[string, Partial<Transaction>]>([
    [
      'gives somebody access to a token',
      { data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [ALICE, 5n] }) },
    ],
    ['also sends the currency of the network', { data: transfer, value: 1n }],
    ['creates a contract', { to: null, data: '0x6000' }],
    ['calls something unknown', { data: '0x12345678' }],
  ])('is never called a transfer if it %s', (_, change) => {
    expect(() => describeTransaction(transaction(change))).toThrow();
  });
});
