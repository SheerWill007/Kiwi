import type { Transaction } from '@kiwi-wallet/shared-types';
import { encodeFunctionData, erc20Abi, parseAbi } from 'viem';
import { describe, expect, test } from 'vitest';

import { describeTransaction, meaningOf, readCall } from '../src/calls.ts';

const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const ALICE = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const CONTRACT = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const NOBODY = '0x0000000000000000000000000000000000000000';
const transaction = (change: Partial<Transaction>) =>
  ({
    type: 'eip1559',
    chainId: 1,
    from: ME,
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
const approve = (amount: bigint) =>
  encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [ALICE, amount] });
const encode = (signature: string, ...args: unknown[]) =>
  encodeFunctionData({ abi: parseAbi([`function ${signature}` as 'function f()']), args } as never);

describe('what a transaction does', () => {
  test.each<[string, Partial<Transaction>, object]>([
    [
      'the currency of the network',
      { to: ALICE, value: 7n },
      { kind: 'send', recipient: ALICE, token: null, amount: 7n },
    ],
    [
      'a token',
      { data: transfer },
      { kind: 'send', recipient: ALICE, token: CONTRACT, amount: 5n },
    ],
    [
      'nothing at all, to take the place of another one',
      { to: ME },
      { kind: 'cancel', recipient: ME, token: null, amount: 0n },
    ],
    [
      'a permission to spend a token',
      { data: approve(5n) },
      { kind: 'approve', recipient: ALICE, token: CONTRACT, amount: 5n },
    ],
    [
      'a higher permission',
      { data: encode('increaseAllowance(address,uint256)', ALICE, 9n) },
      { kind: 'approve', recipient: ALICE, token: CONTRACT, amount: 9n },
    ],
    [
      'a permission that ends',
      { data: approve(0n) },
      { kind: 'revoke', recipient: ALICE, token: CONTRACT, amount: 0n },
    ],
    [
      'a permission for a whole collection',
      { data: encode('setApprovalForAll(address,bool)', ALICE, true) },
      { kind: 'approve', recipient: ALICE, token: null, amount: 0n, collection: CONTRACT },
    ],
    [
      'a permission for a whole collection that ends',
      { data: encode('setApprovalForAll(address,bool)', ALICE, false) },
      { kind: 'revoke', recipient: ALICE, token: null, amount: 0n, collection: CONTRACT },
    ],
    [
      'an item that nobody may move any longer',
      { data: encode('approve(address,uint256)', NOBODY, 9n) },
      {
        kind: 'revoke',
        recipient: NOBODY,
        token: null,
        amount: 0n,
        item: { contract: CONTRACT, id: 9n, amount: 1n },
      },
    ],
    [
      'a unique item',
      { data: encode('safeTransferFrom(address,address,uint256)', ME, ALICE, 9n) },
      {
        kind: 'send-item',
        recipient: ALICE,
        token: null,
        amount: 0n,
        item: { contract: CONTRACT, id: 9n, amount: 1n },
      },
    ],
    [
      'some of the same item',
      {
        data: encode(
          'safeTransferFrom(address,address,uint256,uint256,bytes)',
          ME,
          ALICE,
          9n,
          3n,
          '0x',
        ),
      },
      {
        kind: 'send-item',
        recipient: ALICE,
        token: null,
        amount: 0n,
        item: { contract: CONTRACT, id: 9n, amount: 3n },
      },
    ],
    [
      'an item with instructions for whoever gets it',
      { data: encode('safeTransferFrom(address,address,uint256,bytes)', ME, ALICE, 9n, '0x01') },
      { kind: 'call', recipient: CONTRACT, token: null, amount: 0n },
    ],
    [
      'an item of somebody else',
      { data: encode('safeTransferFrom(address,address,uint256)', ALICE, ME, 9n) },
      { kind: 'call', recipient: CONTRACT, token: null, amount: 0n },
    ],
    [
      'an item or a token, which nobody can tell apart',
      { data: encode('transferFrom(address,address,uint256)', ME, ALICE, 9n) },
      { kind: 'call', recipient: CONTRACT, token: null, amount: 0n },
    ],
    [
      'a new contract, at the address that it will have',
      { to: null, data: '0x6000', value: 3n, nonce: 0 },
      // The first contract of this account always gets this address.
      { kind: 'create', recipient: CONTRACT, token: null, amount: 3n },
    ],
    [
      'something unknown',
      { data: '0x12345678', value: 2n },
      { kind: 'call', recipient: CONTRACT, token: null, amount: 2n },
    ],
    [
      'something that looks like a token transfer, but takes money along',
      { data: transfer, value: 1n },
      { kind: 'call', recipient: CONTRACT, token: null, amount: 1n },
    ],
    [
      'something with the beginning of a transfer only',
      { data: transfer.slice(0, 20) as `0x${string}` },
      { kind: 'call', recipient: CONTRACT, token: null, amount: 0n },
    ],
  ])('can be %s', (_, change, expected) => {
    expect(describeTransaction(transaction(change))).toEqual(expected);
  });

  test('says whether a permission for a collection is given or taken back', () => {
    const all = (isAllowed: boolean) =>
      meaningOf(transaction({ data: encode('setApprovalForAll(address,bool)', ALICE, isAllowed) }));
    expect(all(true)).toEqual({
      kind: 'approve-all',
      spender: ALICE,
      token: CONTRACT,
      isAllowed: true,
    });
    expect(all(false)).toMatchObject({ isAllowed: false });
  });
});

describe('what a website sends', () => {
  const plain = { from: ME.toLowerCase(), to: ALICE.toLowerCase(), value: '0x7' };

  test('is read with checksums and exact numbers', () => {
    expect(readCall(plain)).toEqual({
      from: ME,
      to: ALICE,
      value: 7n,
      data: '0x',
      leastGas: 0n,
      chainId: null,
    });
    const all = {
      ...plain,
      data: '0xABCD',
      gas: '0x5208',
      chainId: '0xa',
      nonce: '0x1',
      type: '0x2',
    };
    expect(readCall(all)).toMatchObject({ data: '0xabcd', leastGas: 21_000n, chainId: 10 });
  });

  test('can use the other names and forms that websites use', () => {
    expect(readCall({ ...plain, input: '0x01', data: '0x01' })).toMatchObject({ data: '0x01' });
    expect(readCall({ ...plain, input: '0x01' })).toMatchObject({ data: '0x01' });
    expect(readCall({ ...plain, gasLimit: 50_000 })).toMatchObject({ leastGas: 50_000n });
    expect(readCall({ ...plain, value: '0x', data: null })).toMatchObject({
      value: 0n,
      data: '0x',
    });
    expect(readCall({ ...plain, to: `0x${ALICE.slice(2).toUpperCase()}` })).toMatchObject({
      to: ALICE,
    });
    expect(readCall({ from: ME, data: '0x6000' })).toMatchObject({ to: null });
  });

  test.each<[string, object | string | null]>([
    ['hands the account over to a contract', { ...plain, authorizationList: [] }],
    ['does so by its type', { ...plain, type: '0x4' }],
    ['carries blobs', { ...plain, type: '0x3' }],
    ['has an unknown type', { ...plain, type: '0x7f' }],
    ['has an unknown field', { ...plain, delegate: ALICE }],
    ['says two different things', { ...plain, data: '0x01', input: '0x02' }],
    ['has no recipient and no code', { from: ME, value: '0x7' }],
    ['has no sender', { to: ALICE }],
    ['has half an address', { ...plain, to: ALICE.slice(0, 20) }],
    ['has a typing mistake in an address', { ...plain, to: ALICE.replace('C5', 'c5') }],
    ['has a name instead of an address', { ...plain, to: 'vitalik.eth' }],
    ['has a negative amount', { ...plain, value: -1 }],
    ['has an amount with a fraction', { ...plain, value: 1.5 }],
    ['has an amount that JavaScript has rounded', { ...plain, value: 2 ** 60 }],
    ['has an amount as text', { ...plain, value: '7' }],
    ['has too large an amount', { ...plain, value: `0x1${'0'.repeat(64)}` }],
    ['has half a byte', { ...plain, data: '0x123' }],
    ['is a list', [plain]],
    ['is a text', 'send it'],
    ['is nothing', null],
  ])('is refused if it %s', (_, input) => {
    expect(() => readCall(input)).toThrow(expect.objectContaining({ code: 'request' }));
  });
});
