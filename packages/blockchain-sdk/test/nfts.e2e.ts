// NFTs on a real node: whose they are, how they move, and collections that cheat. Run with `pnpm test:e2e`.

import type { Address, Hex, Transaction } from '@kiwi-wallet/shared-types';
import { encodeFunctionData, erc20Abi, erc721Abi, getAddress, parseAbi } from 'viem';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { parsePrivateKey, Signer } from '../../wallet-core/src/signer.ts';
import foundry from '../../wallet-core/test/vectors/foundry.json' with { type: 'json' };
import {
  type Ask,
  askNft,
  broadcast,
  checkProgress,
  Connections,
  countOwned,
  describeTransaction,
  findNftPermissions,
  listOwnNfts,
  lookUpCollection,
  marketplacesOn,
  type NftPermission,
  type NftStandard,
  prepareNftRevoke,
  prepareNftTransfer,
} from '../src/index.ts';
import { type Anvil, startAnvil } from './anvil.ts';
import contracts from './contracts/test-tokens.json' with { type: 'json' };

const CHAIN = { chainId: 31337, symbol: 'ETH' };
const signer = new Signer(parsePrivateKey(foundry.accounts[0]?.privateKey ?? ''));
const ME = signer.address;
const FRIEND = '0x7777777777777777777777777777777777001234';
const MAKE = parseAbi([
  'function make(uint256 id)',
  'function make(uint256 id, uint256 amount)',
  'function aim(address token)',
]);

let anvil: Anvil;
let ask: Ask;
let cards: Address;
let stamps: Address;

/** Returns the address of the new contract, if there is one. */
async function call(to: Address | undefined, data: Hex): Promise<Address> {
  const hash = await anvil.rpc<Hex>('eth_sendTransaction', { from: ME, ...(to && { to }), data });
  await anvil.mine();
  const { status, contractAddress } = await anvil.rpc<{
    status: Hex;
    contractAddress: string | null;
  }>('eth_getTransactionReceipt', hash);
  expect(status).toBe('0x1');
  return getAddress(contractAddress ?? to ?? '0x');
}
const deploy = (code: string) => call(undefined, code as Hex);
const make = (to: Address, id: bigint, amount?: bigint) =>
  call(
    to,
    amount === undefined
      ? encodeFunctionData({ abi: MAKE, functionName: 'make', args: [id] })
      : encodeFunctionData({ abi: MAKE, functionName: 'make', args: [id, amount] }),
  );

beforeAll(async () => {
  anvil = await startAnvil();
  ask = new Connections().to({ name: 'Test chain', chainId: 31337, servers: [anvil.url] });
  [cards, stamps] = [await deploy(contracts.Cards), await deploy(contracts.Stamps)];
  for (const id of [1n, 2n, 2n ** 256n - 1n]) await make(cards, id);
  await make(stamps, 7n, 5n);
});
afterAll(() => {
  anvil.stop();
});

const nft = (contract: Address, id: string, standard: NftStandard = 'erc721') => ({
  contract,
  id,
  standard,
});
const prepare = (item: ReturnType<typeof nft>, amount = '1', to = FRIEND, listed: Address[] = []) =>
  prepareNftTransfer(ask, CHAIN, { from: ME, to, nft: item, amount }, 0, listed);
const send = async (transaction: Transaction) => {
  const { raw, hash } = signer.signTransaction(transaction, CHAIN.chainId);
  expect(await broadcast(ask, raw, hash)).toEqual({ status: 'sent' });
  await anvil.mine();
  const progress = await checkProgress(ask, { hash, from: ME, nonce: transaction.nonce });
  expect(progress.status).toBe('confirmed');
};
const problem = (code: string, message: RegExp): unknown =>
  expect.objectContaining({ code, message: expect.stringMatching(message) as string });

test('a collection is recognised by what its contract can do', async () => {
  expect(await lookUpCollection(ask, cards.toLowerCase())).toEqual({
    contract: cards,
    standard: 'erc721',
    name: 'Kiwi Cards',
    total: 3n,
    canList: true,
  });
  expect(await lookUpCollection(ask, stamps)).toEqual({
    contract: stamps,
    standard: 'erc1155',
    name: 'Kiwi Stamps',
    total: null,
    canList: false,
  });
  const none = problem('nft', /no collection/);
  await expect(lookUpCollection(ask, await deploy(contracts.Good))).rejects.toEqual(none);
  await expect(lookUpCollection(ask, FRIEND)).rejects.toEqual(none);
});

test('what somebody owns there can be listed, if the contract can do that', async () => {
  expect(await listOwnNfts(ask, ME, { contract: cards })).toEqual([
    '1',
    '2',
    (2n ** 256n - 1n).toString(),
  ]);
  expect(await listOwnNfts(ask, FRIEND, { contract: cards })).toEqual([]);
  expect(await listOwnNfts(ask, ME, { contract: stamps })).toEqual([]);
});

test('whose an item is comes from its contract, and nobody else', async () => {
  const all = [nft(cards, '1'), nft(cards, '99'), nft(stamps, '7', 'erc1155'), nft(FRIEND, '1')];
  expect(await countOwned(ask, ME, all)).toEqual([1n, 0n, 5n, 0n]);
  expect(await countOwned(ask, FRIEND, all)).toEqual([0n, 0n, 0n, 0n]);
});

test('an item says what its contract has inside, and never what lies somewhere else', async () => {
  expect(await askNft(ask, nft(cards, '1'))).toEqual({
    // Only text. No screen makes anything else out of it.
    name: 'Kiwi <b>card</b>',
    description: 'Written by its own contract.',
    traits: [
      { name: 'Fruit', value: 'Kiwi' },
      { name: 'Seeds', value: '12' },
    ],
  });
  expect(await askNft(ask, nft(stamps, '7', 'erc1155'))).toBeUndefined();
  expect(await askNft(ask, nft(FRIEND, '7'))).toBeUndefined();
});

test('a unique item arrives, and is described as what it is', async () => {
  const { transaction, fee, highestFee, isTried } = await prepare(nft(cards, '1'));
  expect(isTried).toBe(true);
  expect(describeTransaction(transaction)).toEqual({
    kind: 'send-item',
    recipient: FRIEND,
    token: null,
    amount: 0n,
    item: { contract: cards, id: 1n, amount: 1n },
  });
  expect(highestFee).toBeGreaterThan(fee);
  await send(transaction);
  expect(await countOwned(ask, FRIEND, [nft(cards, '1')])).toEqual([1n]);
  // Now it belongs to somebody else.
  await expect(prepare(nft(cards, '1'))).rejects.toEqual(problem('not-enough', /not in your/));
});

test('some of many arrive, but never more than there are', async () => {
  const stamp = nft(stamps, '7', 'erc1155');
  const { transaction } = await prepare(stamp, '3');
  expect(describeTransaction(transaction).item).toEqual({ contract: stamps, id: 7n, amount: 3n });
  await send(transaction);
  expect(await countOwned(ask, FRIEND, [stamp])).toEqual([3n]);
  expect(await countOwned(ask, ME, [stamp])).toEqual([2n]);
  await expect(prepare(stamp, '3')).rejects.toEqual(problem('not-enough', /You have 2 of these/));
  for (const amount of ['0', '-1', '1.5', '', 'all']) {
    await expect(prepare(stamp, amount), amount).rejects.toEqual(problem('amount', /whole/));
  }
});

test('nothing goes to a contract that could never give it back', async () => {
  const app = await deploy(contracts.App);
  await expect(prepare(nft(cards, '2'), '1', app)).rejects.toEqual(problem('would-fail', /fail/));
  // To oneself is pointless, but no problem.
  await prepare(nft(cards, '2'), '1', ME);
});

test('a collection that takes more than the item gets nothing at all', async () => {
  const [token, snare] = [await deploy(contracts.Shared), await deploy(contracts.Snare)];
  await make(snare, 5n);
  await call(snare, encodeFunctionData({ abi: MAKE, functionName: 'aim', args: [token] }));
  const everything = { abi: erc20Abi, functionName: 'approve', args: [snare, 2n ** 256n - 1n] };
  await call(token, encodeFunctionData(everything as never));
  const refusal = problem('would-fail', /take more than the item/);
  await expect(prepare(nft(snare, '5'))).rejects.toEqual(refusal);
  // Also if the token is one that the user knows, whose balance is compared.
  await expect(prepare(nft(snare, '5'), '1', FRIEND, [token])).rejects.toEqual(refusal);
});

test('a collection that only pretends to move something is noticed', async () => {
  const pretender = await deploy(contracts.Pretender);
  await make(pretender, 5n);
  const refusal = problem('would-fail', /would not reach the recipient/);
  await expect(prepare(nft(pretender, '5'))).rejects.toEqual(refusal);
});

describe('who may move something without asking', () => {
  const MARKET = '0x1E0049783F008A0085193E00003D00cd54003c71';
  const allow = (album: Address, operator: Address, isAllowed = true) => {
    const functionName = 'setApprovalForAll';
    return call(
      album,
      encodeFunctionData({ abi: erc721Abi, functionName, args: [operator, isAllowed] }),
    );
  };
  const lend = (album: Address, to: Address, id: bigint) =>
    call(album, encodeFunctionData({ abi: erc721Abi, functionName: 'approve', args: [to, id] }));
  const find = (contract: Address, ids: string[] = [], operators: Address[] = [FRIEND, MARKET]) => {
    const items = ids.map((id) => nft(contract, id));
    return findNftPermissions(ask, ME, { items, collections: [contract], operators });
  };
  const takeBack = async (permission: NftPermission, listed: Address[] = []) => {
    const nonce = 0;
    return prepareNftRevoke(ask, CHAIN, ME, permission, nonce, listed);
  };

  test('is found for a whole collection and for single items, and can be taken back', async () => {
    const album = await deploy(contracts.Album);
    for (const id of [1n, 2n, 3n]) await make(album, id);
    expect(await find(album, ['1', '2', '3'])).toEqual([]);

    await allow(album, FRIEND);
    await lend(album, MARKET, 2n);
    // To oneself is no permission for anybody else.
    await lend(album, ME, 3n);
    const all: NftPermission = { contract: album, id: null, operator: FRIEND };
    const single: NftPermission = { contract: album, id: '2', operator: MARKET };
    expect(await find(album, ['1', '2', '3'])).toEqual([all, single]);
    // Nobody knows about somebody whom Kiwi does not ask about.
    expect(await find(album, [], [MARKET])).toEqual([]);

    const { transaction, isTried } = await takeBack(all);
    expect(isTried).toBe(true);
    expect(describeTransaction(transaction)).toMatchObject({
      kind: 'revoke',
      recipient: FRIEND,
      collection: album,
    });
    await send(transaction);
    expect(await find(album, ['1', '2', '3'])).toEqual([single]);

    const { transaction: next } = await takeBack(single);
    expect(describeTransaction(next)).toMatchObject({
      kind: 'revoke',
      item: { contract: album, id: 2n },
    });
    await send(next);
    expect(await find(album, ['1', '2', '3'])).toEqual([]);
  });

  test('is not about the account once an item has a new owner', async () => {
    const album = await deploy(contracts.Album);
    await make(album, 1n);
    await lend(album, MARKET, 1n);
    await send((await prepare(nft(album, '1'))).transaction);
    // This contract forgets to end the permission, and it is not the only one.
    expect(await find(album, ['1'])).toEqual([]);
  });

  test('is not taken back if the collection does not let go', async () => {
    const album = await deploy(contracts.OpenAlbum);
    const permission = { contract: album, id: null, operator: MARKET } as const;
    expect(await find(album)).toEqual([permission]);
    const refusal = problem('would-fail', /cannot be taken back/);
    await expect(takeBack(permission)).rejects.toEqual(refusal);
  });

  test('is not taken back if that would cost more than the fee', async () => {
    const [token, album] = [await deploy(contracts.Shared), await deploy(contracts.SnareAlbum)];
    await call(album, encodeFunctionData({ abi: MAKE, functionName: 'aim', args: [token] }));
    await allow(album, FRIEND);
    const permission = { contract: album, id: null, operator: FRIEND } as const;
    await expect(takeBack(permission)).rejects.toEqual(problem('would-fail', /would fail/));
    const everything = { abi: erc20Abi, functionName: 'approve', args: [album, 2n ** 256n - 1n] };
    await call(token, encodeFunctionData(everything as never));
    const refusal = problem('would-fail', /take something instead/);
    await expect(takeBack(permission)).rejects.toEqual(refusal);
    await expect(takeBack(permission, [token])).rejects.toEqual(refusal);
  });

  test('can be asked about everywhere, also where there is no such contract', async () => {
    const operators = marketplacesOn(CHAIN.chainId).map(({ address }) => address);
    expect(await find(FRIEND, ['1'], operators)).toEqual([]);
    expect(await find(cards, ['2'], operators)).toEqual([]);
  });
});
