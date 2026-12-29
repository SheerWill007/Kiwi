import type { Address, Hex } from '@kiwi-wallet/shared-types';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  multicall3Abi,
  padHex,
  toFunctionSelector,
  toHex,
} from 'viem';
import { describe, expect, test } from 'vitest';

import type { Ask } from '../src/connections.ts';
import {
  askNft,
  countOwned,
  listOwnNfts,
  lookUpCollection,
  nameCollections,
  type NftPlace,
  readNftId,
} from '../src/nfts.ts';

// What contracts really do is tested on a node, in nfts.e2e.ts. This is about answers that nobody should give.

const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const CARDS = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const STAMPS = '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512';

const word = (value: bigint) => toHex(value, { size: 32 });
const text = (value: string) => encodeAbiParameters([{ type: 'string' }], [value]);

/** A node where contracts answer by the name of the function. A list is one answer after the other. */
function node(contracts: Record<Address, Record<string, Hex | Hex[]>>) {
  const asked: string[] = [];
  const ask: Ask = (method, params, read) => {
    asked.push(method);
    const [{ data }] = params as [{ data: Hex }];
    const { args } = decodeFunctionData({ abi: multicall3Abi, data });
    const calls = args[0] as readonly { target: Address; callData: Hex }[];
    const result = calls.map(({ target, callData }) => {
      const answers = Object.entries(contracts[target] ?? {});
      const found = answers.find(([name]) => callData.startsWith(toFunctionSelector(name)))?.[1];
      const returnData = (Array.isArray(found) ? found.shift() : found) ?? '0x';
      return { success: found !== undefined, returnData };
    });
    const functionName = 'aggregate3';
    return Promise.resolve(
      read(encodeFunctionResult({ abi: multicall3Abi, functionName, result })),
    );
  };
  return { ask, asked };
}
const offline: Ask = () => Promise.reject(new Error('Nobody answers.'));

const SUPPORTS = 'function supportsInterface(bytes4)';
const [YES, NO] = [word(1n), word(0n)];

describe('the number of an item', () => {
  test.each([
    ['7', '7'],
    [' #42 ', '42'],
    ['007', '7'],
    ['0', '0'],
    ['0x2a', '42'],
    [String(2n ** 256n - 1n), String(2n ** 256n - 1n)],
  ])('%s is %s', (typed, id) => {
    expect(readNftId(typed)).toBe(id);
  });

  test.each(['', '#', '-1', '1.5', '1e3', '1 2', 'seven', '0x', '0xg', String(2n ** 256n)])(
    'is not %j',
    (typed) => {
      expect(() => readNftId(typed)).toThrow(expect.objectContaining({ code: 'nft-id' }) as Error);
    },
  );
});

describe('a collection', () => {
  const cards = {
    [SUPPORTS]: [YES, NO, NO],
    'function name()': text('Kiwi\u202e Cards\n'),
    'function totalSupply()': word(10_000n),
  };

  test('is described in words that can be shown', async () => {
    const { ask, asked } = node({ [CARDS]: cards });
    expect(await lookUpCollection(ask, ` ${CARDS.toLowerCase()} `)).toEqual({
      contract: CARDS,
      standard: 'erc721',
      name: 'Kiwi Cards',
      total: 10_000n,
      canList: false,
    });
    expect(asked).toHaveLength(1);
  });

  test('goes by its symbol if it has no name, and by nothing if that is missing too', async () => {
    const symbol = { 'function symbol()': text('CARD') };
    const named = async (rest: Record<string, Hex | Hex[]>) =>
      (await lookUpCollection(node({ [CARDS]: { [SUPPORTS]: [YES, NO, NO], ...rest } }).ask, CARDS))
        .name;
    expect(await named(symbol)).toBe('CARD');
    expect(await named({ ...symbol, 'function name()': text('\u200b') })).toBe('CARD');
    expect(await named({ 'function name()': '0x1234' })).toBe('');
    expect(await named({ 'function name()': text('x'.repeat(5000)) })).toHaveLength(60);
  });

  test('with several of the same has no size, and cannot list anything', async () => {
    const { ask } = node({ [STAMPS]: { ...cards, [SUPPORTS]: [NO, YES, YES] } });
    expect(await lookUpCollection(ask, STAMPS)).toMatchObject({
      standard: 'erc1155',
      total: null,
      canList: false,
    });
  });

  test.each([
    ['says that it is none', { ...cards, [SUPPORTS]: NO }],
    ['says nothing about it', { 'function name()': text('Token') }],
    ['answers nonsense', { ...cards, [SUPPORTS]: word(2n) }],
  ])('is none if its contract %s', async (_, answers) => {
    const { ask } = node({ [CARDS]: answers });
    await expect(lookUpCollection(ask, CARDS)).rejects.toMatchObject({ code: 'nft' });
  });

  test('has an address, or nobody gets asked', async () => {
    for (const typed of ['', 'cards', '0x12', 'cards.eth']) {
      await expect(lookUpCollection(offline, typed)).rejects.toMatchObject({ code: 'nft' });
    }
    await expect(lookUpCollection(offline, CARDS)).rejects.toThrow('Nobody answers.');
  });

  test('can be one of several that are named at once', async () => {
    const { ask, asked } = node({ [CARDS]: cards, [STAMPS]: { 'function name()': '0x' } });
    expect(await nameCollections(ask, [CARDS, STAMPS, ME])).toEqual(
      new Map([[CARDS, 'Kiwi Cards']]),
    );
    expect(asked).toHaveLength(1);
    expect(await nameCollections(offline, [])).toEqual(new Map());
  });
});

describe('what somebody owns', () => {
  const nft = (contract: Address, id: string) => ({ contract, id, standard: 'erc721' }) as const;

  test('is nothing that a contract does not confirm', async () => {
    const owner = (address: Hex) => ({ 'function ownerOf(uint256)': padHex(address) });
    const all = [nft(CARDS, '1'), nft(STAMPS, '1'), nft(ME, '1')];
    const { ask } = node({ [CARDS]: owner(ME), [STAMPS]: { 'function ownerOf(uint256)': '0x12' } });
    expect(await countOwned(ask, ME, all)).toEqual([1n, 0n, 0n]);
    expect(await countOwned(node({ [CARDS]: owner(STAMPS) }).ask, ME, all)).toEqual([0n, 0n, 0n]);
    await expect(countOwned(offline, ME, all)).rejects.toThrow();
  });

  test('is listed up to a limit, whatever a contract claims', async () => {
    const own = (count: bigint) =>
      node({
        [CARDS]: {
          'function balanceOf(address)': word(count),
          'function tokenOfOwnerByIndex(address,uint256)': word(7n),
        },
      }).ask;
    expect(await listOwnNfts(own(2n), ME, { contract: CARDS })).toEqual(['7', '7']);
    expect(await listOwnNfts(own(2n ** 256n - 1n), ME, { contract: CARDS })).toHaveLength(50);
    expect(await listOwnNfts(node({}).ask, ME, { contract: CARDS })).toEqual([]);
  });
});

describe('what an item says about itself', () => {
  const item: NftPlace & { standard: 'erc721' } = { contract: CARDS, id: '7', standard: 'erc721' };
  const says = (uri: Hex) => node({ [CARDS]: { 'function tokenURI(uint256)': uri } }).ask;

  test('counts only if it is inside the contract', async () => {
    expect(await askNft(says(text('data:application/json,{"name":"Card"}')), item)).toEqual({
      name: 'Card',
      description: '',
      traits: [],
    });
    for (const uri of [
      'https://creator.example/7.json',
      'ipfs://bafy/7',
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'javascript:alert(1)',
      '',
    ]) {
      expect(await askNft(says(text(uri)), item), uri).toBeUndefined();
    }
  });

  test('is nothing if a server cannot find out, and that is no problem', async () => {
    expect(await askNft(offline, item)).toBeUndefined();
    expect(await askNft(says('0xff'), item)).toBeUndefined();
    expect(await askNft(node({}).ask, item)).toBeUndefined();
  });
});
