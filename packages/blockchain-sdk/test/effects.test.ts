import type { Address, Hex, Transaction } from '@kiwi-wallet/shared-types';
import { encodeAbiParameters, encodeFunctionData, erc20Abi, padHex, parseAbi, toHex } from 'viem';
import { describe, expect, test } from 'vitest';

import type { Ask } from '../src/connections.ts';
import { findEffects, isUnlimited, statedEffects } from '../src/effects.ts';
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
/** The events of Permit2, for a permission from a transaction and for one from a signature. */
const SHARED_APPROVAL = '0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b';
const SHARED_PERMIT = '0xc6a377bfc4eb120024a8ac08eef205be16b817020812c73223e81d1bdb9708ec';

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
      log(APP, [SINGLE, APP, NOBODY, ME], encodeAbiParameters(pair, [5n, 3n])),
      log(
        APP,
        [BATCH, APP, ME, ALICE],
        encodeAbiParameters(lists, [
          [6n, 7n],
          [1n, 20n],
        ]),
      ),
      // Only pretends to be one of these.
      log(APP, [BATCH, APP, ME, ALICE], '0x1234'),
    ];
    const effects = await effectsOf({ logs });
    expect(effects?.items).toEqual([
      { collection: UNKNOWN, id: 42n, amount: 1n, isIncoming: false },
      { collection: APP, id: 5n, amount: 3n, isIncoming: true },
      { collection: APP, id: 6n, amount: 1n, isIncoming: false },
      { collection: APP, id: 7n, amount: 20n, isIncoming: false },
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

  /** An amount, and the time until which it counts. */
  const until = (amount: bigint): Hex =>
    encodeAbiParameters([{ type: 'uint160' }, { type: 'uint48' }], [amount, 2 ** 40]);

  test('are found in a contract that spends tokens for others, such as Permit2', async () => {
    const most = 2n ** 160n - 1n;
    const logs = [
      log(APP, [SHARED_APPROVAL, ME, LISTED, ALICE], until(most)),
      log(APP, [SHARED_PERMIT, ME, UNKNOWN, ALICE], until(7n)),
      // Of somebody else, and one that is gone at the end.
      log(APP, [SHARED_APPROVAL, ALICE, LISTED, APP], until(900n)),
      log(APP, [SHARED_APPROVAL, ME, UNKNOWN, LISTED], until(5n)),
      log(APP, [SHARED_APPROVAL, ME, UNKNOWN, LISTED], until(0n)),
    ];
    expect((await effectsOf({ logs }))?.grants).toEqual([
      { kind: 'token', token: LISTED, spender: ALICE, amount: most },
      { kind: 'token', token: UNKNOWN, spender: ALICE, amount: 7n },
    ]);
  });

  test('cannot be hidden by a contract that makes up an event', async () => {
    const logs = [
      log(LISTED, [APPROVAL, ME, ALICE], word(500n)),
      log(APP, [SHARED_APPROVAL, ME, LISTED, ALICE], until(500n)),
      log(UNKNOWN, [SHARED_APPROVAL, ME, LISTED, ALICE], until(0n)),
      log(UNKNOWN, [APPROVAL, ME, ALICE], word(0n)),
    ];
    const grant = { kind: 'token', token: LISTED, spender: ALICE, amount: 500n };
    expect((await effectsOf({ logs }))?.grants).toEqual([grant, grant]);
  });

  const approve = (amount: bigint, spender: Address = ALICE) =>
    encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] });

  describe('are read from the transaction, if the token does not report them', () => {
    const grantsAfter = async (data: Hex, logs: object[] = []) => {
      const wish = { ...transaction, value: 0n, data };
      return (await findEffects(nodeThatSays({ logs }, 1), wish, []))?.grants;
    };

    test('for an amount, and for a whole collection', async () => {
      const grant = { token: APP, spender: ALICE };
      expect(await grantsAfter(approve(5n))).toEqual([{ kind: 'token', ...grant, amount: 5n }]);
      expect(await grantsAfter(approve(0n))).toEqual([]);
      const forAll: Hex = `0xa22cb465${word(ALICE).slice(2)}${word(1n).slice(2)}`;
      expect(await grantsAfter(forAll)).toEqual([{ kind: 'all', ...grant }]);
    });

    test('but what it reports counts more', async () => {
      const logs = [log(APP, [APPROVAL, ME, ALICE], word(900n))];
      expect(await grantsAfter(approve(5n), logs)).toEqual([
        { kind: 'token', token: APP, spender: ALICE, amount: 900n },
      ]);
    });

    test('and the number of a unique item is not taken for an amount', async () => {
      const logs = [log(APP, [APPROVAL, ME, ALICE, 5n])];
      expect(await grantsAfter(approve(5n), logs)).toEqual([
        { kind: 'item', token: APP, spender: ALICE, id: 5n },
      ]);
      const gone = [log(APP, [APPROVAL, ME, NOBODY, 5n])];
      expect(await grantsAfter(approve(5n, NOBODY), gone)).toEqual([]);
    });
  });

  test('are read from the transaction, if nobody can try it out', () => {
    const grants = (data: Hex) => statedEffects({ ...transaction, value: 0n, data }).grants;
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

describe('what leaves, if nobody can try it out,', () => {
  const says = (change: Partial<Transaction>) => {
    const wish = { ...transaction, value: 0n, ...change } as Transaction;
    const { changes, items } = statedEffects(wish);
    return { changes, items };
  };
  const nothing = { changes: [], items: [] };

  test('is read from the transaction', () => {
    const send = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [ALICE, 5n] });
    expect(says({ to: ALICE, value: 7n, data: '0x' })).toEqual({
      changes: [{ token: null, amount: -7n }],
      items: [],
    });
    expect(says({ data: send })).toEqual({ changes: [{ token: APP, amount: -5n }], items: [] });
    // Whatever a contract does with it, it gets that much.
    expect(says({ data: '0x12345678', value: 7n })).toEqual({
      changes: [{ token: null, amount: -7n }],
      items: [],
    });
    expect(says({ to: null, data: '0x6000', value: 7n }).changes).toEqual([
      { token: null, amount: -7n },
    ]);
    expect(says({ data: '0x12345678' })).toEqual(nothing);
  });

  test('can be an NFT, if it belongs to the account', () => {
    const abi = parseAbi(['function safeTransferFrom(address, address, uint256, uint256, bytes)']);
    const move = (owner: Hex, to: Hex) =>
      encodeFunctionData({ abi, args: [owner, to, 9n, 3n, '0x'] });
    expect(says({ data: move(ME, ALICE) })).toEqual({
      changes: [],
      items: [{ collection: APP, id: 9n, amount: 3n, isIncoming: false }],
    });
    expect(says({ data: move(UNKNOWN, ALICE) })).toEqual(nothing);
    expect(says({ data: move(ME, ME) })).toEqual(nothing);
  });

  test('is nothing if somebody sends it to themselves', () => {
    expect(says({ to: ME, value: 7n, data: '0x' })).toEqual(nothing);
  });
});
