import type { Address, Hex, Transaction } from '@kiwi-wallet/shared-types';
import { encodeAbiParameters, encodeFunctionData, erc20Abi, padHex, toHex } from 'viem';
import { describe, expect, test } from 'vitest';

import type { Ask } from '../src/connections.ts';
import { findEffects, grantsOf, isUnlimited } from '../src/effects.ts';
import { NetworkError, Reverted } from '../src/errors.ts';

const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const APP = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const ALICE = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const LISTED = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const UNKNOWN = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
const NOBODY = '0x0000000000000000000000000000000000000000';

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
const FOR_ALL = '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31';
const SINGLE = '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62';
const BATCH = '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb';

const transaction: Transaction = {
  type: 'legacy',
  chainId: 1,
  from: ME,
  to: APP,
  nonce: 0,
  gas: 100_000n,
  gasPrice: 1n,
  value: 10n,
  data: '0x12345678',
};

const word = (value: string | bigint): Hex =>
  padHex(typeof value === 'bigint' ? toHex(value) : (value as Hex), { size: 32 });
const log = (address: Address, topics: (string | bigint)[], data: Hex = '0x') => ({
  address: address.toLowerCase(),
  topics: topics.map(word),
  data,
});
interface Tried {
  /** What the account owns: the currency of the network first, then every listed token. */
  readonly before?: readonly (bigint | null)[];
  readonly after?: readonly (bigint | null)[];
  readonly logs?: object[];
  readonly status?: string;
}
const nodeThatSays = ({ before, after, logs = [], status = '0x1' }: Tried, size: number): Ask => {
  const count = (amounts: readonly (bigint | null)[] = Array<null>(size).fill(null)) =>
    amounts.map((amount) =>
      amount === null
        ? { status: '0x0', returnData: '0x', logs: [] }
        : { status: '0x1', returnData: word(amount), logs: [] },
    );
  const calls = [...count(before), { status, returnData: '0x', logs }, ...count(after)];
  return (method, _, read) => {
    expect(method).toBe('eth_simulateV1');
    return Promise.resolve(read([{ calls }]));
  };
};
const effectsOf = (tried: Tried, listed: Address[] = []) =>
  findEffects(nodeThatSays(tried, listed.length + 1), transaction, listed);

describe('what a transaction would change', () => {
  test('is the difference between before and after, not what somebody says', async () => {
    const logs = [
      // The listed token claims to give something, and takes something instead.
      log(LISTED, [TRANSFER, APP, ME], word(1000n)),
    ];
    const effects = await effectsOf({ before: [100n, 50n], after: [90n, 20n], logs }, [LISTED]);
    expect(effects?.changes).toEqual([
      { token: null, amount: -10n },
      { token: LISTED, amount: -30n },
    ]);
  });

  test('includes money that comes back', async () => {
    const effects = await effectsOf({ before: [100n], after: [400n] });
    expect(effects?.changes).toEqual([{ token: null, amount: 300n }]);
  });

  test('includes tokens that nobody has listed, as far as their events say', async () => {
    const logs = [
      log(UNKNOWN, [TRANSFER, APP, ME], word(7n)),
      log(UNKNOWN, [TRANSFER, ME, ALICE], word(3n)),
      // Between others, to oneself, and one without an amount.
      log(UNKNOWN, [TRANSFER, APP, ALICE], word(900n)),
      log(UNKNOWN, [TRANSFER, ME, ME], word(900n)),
      log(UNKNOWN, [TRANSFER, APP, ME]),
    ];
    const effects = await effectsOf({ before: [10n], after: [10n], logs });
    expect(effects?.changes).toEqual([{ token: UNKNOWN, amount: 4n }]);
  });

  test('counts the currency once, on networks that report it like a token', async () => {
    const native = '0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE';
    const logs = [log(native, [TRANSFER, ME, APP], word(10n))];
    const effects = await effectsOf({ before: [100n], after: [90n], logs });
    expect(effects?.changes).toEqual([{ token: null, amount: -10n }]);
  });

  test('is at least what the transaction takes along, if the network cannot count', async () => {
    const effects = await effectsOf({});
    expect(effects).toEqual({ changes: [{ token: null, amount: -10n }], items: [], grants: [] });
  });

  test('leaves out a token that does not say how much there is', async () => {
    const tried = { before: [100n, null], after: [100n, 5n] };
    expect((await effectsOf(tried, [LISTED]))?.changes).toEqual([]);
  });

  test('lists unique items, one by one and in groups', async () => {
    const pair = [{ type: 'uint256' }, { type: 'uint256' }] as const;
    const lists = [{ type: 'uint256[]' }, { type: 'uint256[]' }] as const;
    const logs = [
      log(UNKNOWN, [TRANSFER, ME, ALICE, 42n]),
      log(APP, [SINGLE, APP, NOBODY, ME], encodeAbiParameters(pair, [5n, 1n])),
      log(
        APP,
        [BATCH, APP, ME, ALICE],
        encodeAbiParameters(lists, [
          [6n, 7n],
          [1n, 1n],
        ]),
      ),
      // Only pretends to be one of these.
      log(APP, [BATCH, APP, ME, ALICE], '0x1234'),
    ];
    const effects = await effectsOf({ logs });
    expect(effects?.items).toEqual([
      { collection: UNKNOWN, id: 42n, isIncoming: false },
      { collection: APP, id: 5n, isIncoming: true },
      { collection: APP, id: 6n, isIncoming: false },
      { collection: APP, id: 7n, isIncoming: false },
    ]);
  });
});

describe('permissions that somebody would get', () => {
  test('are found wherever they happen on the way', async () => {
    const logs = [
      log(LISTED, [APPROVAL, ME, APP], word(500n)),
      log(UNKNOWN, [APPROVAL, ME, ALICE, 9n]),
      log(UNKNOWN, [FOR_ALL, ME, APP], word(1n)),
      // Of somebody else.
      log(LISTED, [APPROVAL, ALICE, APP], word(900n)),
      log(UNKNOWN, [FOR_ALL, ALICE, LISTED], word(1n)),
    ];
    expect((await effectsOf({ logs }))?.grants).toEqual([
      { kind: 'token', token: LISTED, spender: APP, amount: 500n },
      { kind: 'item', token: UNKNOWN, spender: ALICE, id: 9n },
      { kind: 'all', token: UNKNOWN, spender: APP },
    ]);
  });

  test('do not count if they are gone at the end', async () => {
    const logs = [
      log(LISTED, [APPROVAL, ME, APP], word(500n)),
      log(LISTED, [APPROVAL, ME, APP], word(0n)),
      log(UNKNOWN, [APPROVAL, ME, ALICE, 9n]),
      log(UNKNOWN, [APPROVAL, ME, NOBODY, 9n]),
      log(UNKNOWN, [FOR_ALL, ME, APP], word(1n)),
      log(UNKNOWN, [FOR_ALL, ME, APP], word(0n)),
    ];
    expect((await effectsOf({ logs }))?.grants).toEqual([]);
  });

  test('are read from the transaction, if nobody can try it out', () => {
    const approve = (amount: bigint) =>
      encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [ALICE, amount] });
    const grants = (data: Hex) => grantsOf({ ...transaction, value: 0n, data });
    expect(grants(approve(5n))).toEqual([
      { kind: 'token', token: APP, spender: ALICE, amount: 5n },
    ]);
    expect(grants(approve(0n))).toEqual([]);
    expect(grants('0x12345678')).toEqual([]);
    const forAll = (last: string): Hex =>
      `0xa22cb465${word(ALICE).slice(2)}${last.padStart(64, '0')}`;
    expect(grants(forAll('1'))).toEqual([{ kind: 'all', token: APP, spender: ALICE }]);
    expect(grants(forAll('0'))).toEqual([]);
  });

  test.each([
    [2n ** 256n - 1n, true],
    [2n ** 160n - 1n, true],
    [2n ** 128n - 1n, true],
    // The most that some tokens can store.
    [2n ** 96n - 1n, true],
    [2n ** 96n, false],
    [10n ** 30n, false],
    [0n, false],
  ])('of %d is unlimited: %s', (amount, expected) => {
    expect(isUnlimited(amount)).toBe(expected);
  });
});

describe('without an answer', () => {
  const ask =
    (error: Error): Ask =>
    () =>
      Promise.reject(error);

  test('nothing is said about a transaction that nobody can try out', async () => {
    const error = new NetworkError('no-server', '');
    expect(await findEffects(ask(error), transaction, [])).toBeNull();
  });

  test('one that would fail is an error', async () => {
    const failure: unknown = expect.objectContaining({ code: 'would-fail' });
    await expect(effectsOf({ status: '0x0' })).rejects.toEqual(failure);
    await expect(findEffects(ask(new Reverted()), transaction, [])).rejects.toEqual(failure);
  });

  test('an answer with a missing part is refused', async () => {
    const short: Ask = (_, __, read) => Promise.resolve(read([{ calls: [{ status: '0x1' }] }]));
    await expect(findEffects(short, transaction, [])).rejects.toThrow();
  });
});
