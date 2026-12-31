import type { Address, Hex, Transaction } from '@kiwi-wallet/shared-types';
import { describe, expect, test } from 'vitest';

import {
  type Activity,
  addSent,
  allowedIn,
  markRefused,
  nextNonce,
  packTransaction,
  pendingOn,
  readActivity,
  recipientsOf,
  type Sent,
  settle,
  unpackTransaction,
} from '../src/activity.ts';

const ME: Address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const ALICE: Address = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const hash = (digit: number): Hex => `0x${String(digit).repeat(64)}`;

const TRANSACTION: Transaction = {
  type: 'eip1559',
  chainId: 1,
  from: ME,
  to: ALICE,
  nonce: 7,
  gas: 21_000n,
  value: 10n ** 30n,
  data: '0x',
  maxFeePerGas: 5n,
  maxPriorityFeePerGas: 0n,
};
const sent = (digit: number, change: Partial<Sent> = {}): Sent => ({
  hash: hash(digit),
  chainId: 1,
  from: ME,
  nonce: 7,
  kind: 'send',
  recipient: ALICE,
  token: null,
  amount: '1000000000000000000000000000000',
  sentAt: 1_800_000_000_000,
  approval: 'the first',
  status: 'pending',
  open: { raw: '0x02', transaction: packTransaction(TRANSACTION) },
  ...change,
});
const ITEM = { contract: ALICE, id: '7', amount: '1', name: 'Card', collection: 'Cards' };
const ALBUM = { contract: ALICE, name: 'Album' };
const statuses = (activity: Activity) => activity.map(({ status }) => status);
const confirmed = { status: 'confirmed', block: 100, fee: 5n } as const;

describe('what was sent', () => {
  test('gets its result, and forgets how to send it again', () => {
    const [done] = settle([sent(1)], hash(1), confirmed);
    expect(done).toMatchObject({ status: 'confirmed', block: 100, fee: '5' });
    expect(done).not.toHaveProperty('open');
  });

  test('replaces the others with the same number, and no more', () => {
    const others = [
      sent(3, { nonce: 8 }),
      sent(4, { chainId: 10 }),
      sent(5, { from: ALICE }),
      sent(6, { status: 'failed' }),
    ];
    const after = settle([sent(2), sent(1), ...others], hash(2), confirmed);
    expect(statuses(after)).toEqual([
      'confirmed',
      'replaced',
      'pending',
      'pending',
      'pending',
      'failed',
    ]);
  });

  test('stays as it is while nothing is known', () => {
    const before = [sent(1)];
    expect(settle(before, hash(1), { status: 'waiting' })).toBe(before);
    expect(settle(before, hash(1), { status: 'missing' })).toBe(before);
    expect(settle(before, hash(9), confirmed)).toBe(before);
  });

  test('can be refused, but only while it is pending', () => {
    expect(markRefused([sent(1)], hash(1), 'funds')[0]).toMatchObject({
      status: 'refused',
      reason: 'funds',
    });
    const done = settle([sent(1)], hash(1), confirmed);
    expect(markRefused(done, hash(1), 'funds')).toEqual(done);
  });

  test('is kept up to a limit, and what is pending is never dropped', () => {
    let activity: Activity = [sent(1)];
    for (let count = 0; count < 250; count++) {
      activity = addSent(activity, sent(2, { status: 'confirmed', sentAt: count }));
    }
    expect(activity).toHaveLength(200);
    expect(activity[0]?.sentAt).toBe(249);
    expect(activity.at(-1)).toEqual(sent(1));
  });
});

test('the next number comes after everything that is still pending', () => {
  const activity = [sent(1), sent(2, { nonce: 9 }), sent(3, { nonce: 20, status: 'confirmed' })];
  expect(nextNonce(activity, 1, ME)).toBe(10);
  expect(nextNonce(activity, 1, ALICE)).toBe(0);
  expect(nextNonce(activity, 10, ME)).toBe(0);
  expect(pendingOn(activity, 1)).toHaveLength(2);
});

test('somebody is only known after something really arrived there', () => {
  const activity = [
    sent(1),
    sent(2, { status: 'failed' }),
    sent(3, { status: 'confirmed', kind: 'cancel', recipient: ME }),
  ];
  expect(recipientsOf(activity)).toEqual([]);
  expect(recipientsOf([...activity, sent(4, { status: 'confirmed' })])).toEqual([ALICE]);
  // An NFT counts as well, but not if a website has chosen who gets it.
  const item = sent(5, { status: 'confirmed', kind: 'send-item', item: ITEM });
  expect(recipientsOf([item])).toEqual([ALICE]);
  expect(recipientsOf([{ ...item, site: 'https://app.example' }])).toEqual([]);
});

describe('stored activity', () => {
  test('is read back exactly, also a transaction with numbers that are too large for JSON', () => {
    const nft = sent(3, { kind: 'send-item', item: { ...ITEM, id: '9'.repeat(77) } });
    const activity = [sent(1), ...settle([sent(2)], hash(2), confirmed), nft];
    const read = readActivity(JSON.parse(JSON.stringify(activity)));
    expect(read).toEqual(activity);
    expect(unpackTransaction(read[0]?.open?.transaction ?? {})).toEqual(TRANSACTION);
  });

  test('loses only the entries that cannot be read', () => {
    const broken = [
      { ...sent(1), hash: '0x1' },
      { ...sent(1), amount: '1.5' },
      { ...sent(1), status: 'done' },
      { ...sent(1), kind: 'swap' },
      { ...sent(1), recipient: 'Alice' },
      { ...sent(1), nonce: '7' },
      { ...sent(1), approval: 7 },
      { ...sent(1), token: { symbol: 'USDC' } },
      { ...sent(1), kind: 'send-item' },
      { ...sent(1), item: ITEM },
      { ...sent(1), kind: 'send-item', item: { ...ITEM, id: '0x7' } },
      { ...sent(1), kind: 'send-item', item: { ...ITEM, contract: 'Cards' } },
      { ...sent(1), kind: 'send-item', item: { ...ITEM, name: 7 } },
      { ...sent(1), kind: 'send-item', item: ITEM, collection: ALBUM },
      { ...sent(1), kind: 'approve', item: ITEM },
      { ...sent(1), kind: 'revoke', item: ITEM, collection: ALBUM },
      { ...sent(1), collection: ALBUM },
      { ...sent(1), kind: 'approve', collection: { ...ALBUM, contract: 'Album' } },
      { ...sent(1), kind: 'approve', collection: { contract: ALICE } },
      null,
    ];
    expect(readActivity([...broken, sent(2)])).toEqual([sent(2)]);
    expect(() => readActivity({})).toThrow();
  });
});

describe('permissions for NFTs', () => {
  const approve = sent(4, { kind: 'approve', collection: ALBUM });

  test('are read again with what they are for', () => {
    const all = [
      approve,
      sent(5, { kind: 'revoke', collection: ALBUM }),
      sent(6, { kind: 'revoke', item: ITEM }),
      sent(7, { kind: 'approve' }),
    ];
    expect(readActivity(JSON.parse(JSON.stringify(all)))).toEqual(all);
  });

  test('say whom an account has allowed something, here and nowhere else', () => {
    const all = [
      approve,
      sent(5, { kind: 'revoke', collection: ALBUM }),
      sent(6, { kind: 'approve' }),
      sent(7, { kind: 'approve', collection: ALBUM, chainId: 10 }),
      sent(8, { kind: 'approve', collection: ALBUM, from: ALICE }),
    ];
    expect(allowedIn(all, 1, ME)).toEqual([{ contract: ALICE, operator: ALICE }]);
  });
});
