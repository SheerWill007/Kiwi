// @vitest-environment node
import { BUILT_IN, parseAmount, type Priced } from '@kiwi-wallet/blockchain-sdk';
import { expect, test } from 'vitest';

import { aboutFee, aboutToken, aboutWork } from '../src/background/cautions.ts';

const [ethereum] = BUILT_IN;
if (!ethereum) throw new Error('There is no network.');
const network = { ...ethereum, hasOwnServer: false, isBuiltIn: true };

const priced = (gas: bigint, fee: string) =>
  ({ fee: parseAmount(fee, 18), transaction: { gas } }) as Priced;

test.each([
  ['a transfer for the usual fee', 21_000n, '0.0099', false],
  ['a transfer for far more', 21_000n, '0.0101', true],
  // Making a contract takes about forty times as much work, so it may cost that much more.
  ['a new contract for forty times as much', 2_600_000n, '0.39', false],
  ['a new contract for far more', 2_600_000n, '0.41', true],
])('%s: is the fee unusual?', (_, gas, fee, isUnusual) => {
  const expected = isUnusual ? [{ kind: 'unusual-fee', isDangerous: true }] : [];
  expect(aboutFee(priced(gas, fee), network)).toEqual(expected);
});

test('nobody knows what is usual on a network that the user added', () => {
  const { highFee, ...added } = network;
  expect(highFee).toBe('0.01');
  expect(aboutFee(priced(21_000n, '5'), added)).toEqual([]);
  expect(aboutWork(priced(30_000_000n, '5'), added)).toEqual([
    { kind: 'much-work', isDangerous: false },
  ]);
});

test.each([
  ['a usual transfer', 65_000n, '0.02', undefined],
  ['a collection that keeps many lists', 1_000_000n, '0.02', undefined],
  // On some networks this costs next to nothing, so nobody has to tick a box for it.
  ['far too much, but cheap', 1_000_001n, '0.0099', false],
  ['far too much, and expensive', 1_000_001n, '0.0101', true],
])('%s: is it too much work for a transfer?', (_, gas, fee, isDangerous) => {
  const expected = isDangerous === undefined ? [] : [{ kind: 'much-work', isDangerous }];
  expect(aboutWork(priced(gas, fee), network)).toEqual(expected);
});

test('a token that nobody has checked is called that, and one that imitates another more so', () => {
  const token = {
    address: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
    name: 'Something',
    decimals: 18,
    isHidden: false,
  } as const;
  expect(aboutToken({ ...token, symbol: 'USDC', isVerified: true }, network)).toEqual([]);
  expect(aboutToken({ ...token, symbol: 'NEW', isVerified: false }, network)).toEqual([
    { kind: 'unverified', isDangerous: false },
  ]);
  expect(aboutToken({ ...token, symbol: 'U5DC', isVerified: false }, network)).toEqual([
    { kind: 'imitation', isDangerous: true, of: 'USDC' },
  ]);
});
