import { describe, expect, test } from 'vitest';

import { readPermit, readSignedPayment } from '../src/permits.ts';

const COIN = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const OTHER = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const APP = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const MOST = 2n ** 256n - 1n;

const read = (primaryType: string, message: object) =>
  readPermit({
    primaryType,
    domain: { name: 'Something', verifyingContract: COIN.toLowerCase() },
    message: message as Record<string, unknown>,
  });
const grant = (amount: bigint, token = COIN) => ({ kind: 'token', token, spender: APP, amount });

describe('permission to spend a token, given by a signature', () => {
  test('for one token, as in EIP-2612', () => {
    const permit = { owner: ME, spender: APP, value: '250', nonce: 0, deadline: '0xffffffff' };
    expect(read('Permit', permit)).toEqual([grant(250n)]);
  });

  test('for all of it, as in the first version of DAI', () => {
    const permit = { holder: ME, spender: APP, nonce: 0, expiry: 0 };
    expect(read('Permit', { ...permit, allowed: true })).toEqual([grant(MOST)]);
    expect(read('Permit', { ...permit, allowed: false })).toEqual([grant(0n)]);
  });

  test.each(['PermitSingle', 'PermitBatch'])('with %s, again and again', (kind) => {
    const details = { token: OTHER, amount: '0x10', expiration: 1, nonce: 0 };
    const all = kind === 'PermitBatch' ? [details, { ...details, token: COIN }] : details;
    const expected = kind === 'PermitBatch' ? [grant(16n, OTHER), grant(16n)] : [grant(16n, OTHER)];
    expect(read(kind, { details: all, spender: APP, sigDeadline: 1 })).toEqual(expected);
  });

  test.each([
    'PermitTransferFrom',
    'PermitWitnessTransferFrom',
    'PermitBatchTransferFrom',
    'PermitBatchWitnessTransferFrom',
  ])('with %s, for a single time', (kind) => {
    const permitted = { token: OTHER, amount: 99 };
    const message = { permitted: kind.includes('Batch') ? [permitted] : permitted, spender: APP };
    expect(read(kind, message)).toEqual([grant(99n, OTHER)]);
  });
});

describe('everything else', () => {
  test.each<[string, string, object]>([
    ['another kind', 'Order', { spender: APP, value: 1 }],
    ['a permit without somebody who may spend', 'Permit', { owner: ME, value: 1 }],
    ['a permit without an amount', 'Permit', { owner: ME, spender: APP }],
    ['a permit with nonsense for a token', 'PermitSingle', { details: 'all', spender: APP }],
    ['a permit with nonsense for an amount', 'Permit', { spender: APP, value: 'all of it' }],
  ])('is not called a permit: %s', (_, kind, message) => {
    expect(read(kind, message)).toBeUndefined();
  });
});

describe('a payment by signature, as in EIP-3009', () => {
  const pay = (primaryType: string, change: object = {}, verifyingContract: unknown = COIN) =>
    readSignedPayment({
      primaryType,
      domain: { name: 'USD Coin', version: '2', chainId: 1, verifyingContract },
      message: {
        from: ME.toLowerCase(),
        to: APP,
        value: '1500000',
        validAfter: 0,
        validBefore: '0x6b49d200',
        nonce: `0x${'12'.repeat(32)}`,
        ...change,
      },
    });

  test.each([
    ['TransferWithAuthorization', false],
    ['ReceiveWithAuthorization', true],
  ])('%s says who gets what, and until when', (kind, isForRecipient) => {
    expect(pay(kind)).toEqual({
      token: COIN,
      from: ME,
      to: APP,
      amount: 1_500_000n,
      after: 0n,
      before: 1_800_000_000n,
      isForRecipient,
    });
  });

  test.each<[string, string, object?, unknown?]>([
    ['another kind', 'CancelAuthorization'],
    ['one without a recipient', 'TransferWithAuthorization', { to: undefined }],
    ['one with nonsense for an amount', 'TransferWithAuthorization', { value: 'all of it' }],
    ['one without an end', 'ReceiveWithAuthorization', { validBefore: null }],
    ['one that names no token', 'TransferWithAuthorization', {}, 'USDC'],
  ])('is not seen in %s', (_, kind, change, token) => {
    expect(pay(kind, change, token)).toBeUndefined();
  });

  test('is no permission to spend, and a permission is no payment', () => {
    expect(read('TransferWithAuthorization', { spender: APP, value: 1 })).toBeUndefined();
    expect(pay('Permit', { spender: APP })).toBeUndefined();
  });
});
