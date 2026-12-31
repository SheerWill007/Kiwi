import type { Address, Hex } from '@kiwi-wallet/shared-types';
import {
  decodeFunctionData,
  encodeFunctionResult,
  erc721Abi,
  getAddress,
  multicall3Abi,
  padHex,
  toHex,
} from 'viem';
import { describe, expect, test } from 'vitest';

import type { Ask } from '../src/connections.ts';
import { marketplacesOn } from '../src/marketplaces.ts';
import { findNftPermissions } from '../src/nft-permissions.ts';

// What contracts really do is tested on a node, in nfts.e2e.ts. This is about answers that nobody should give.

const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const ALBUM = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const STAMPS = '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512';
const MARKET = '0x1E0049783F008A0085193E00003D00cd54003c71';
const THIEF = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

const word = (value: bigint) => toHex(value, { size: 32 });
type Question = ReturnType<typeof decodeFunctionData<typeof erc721Abi>>;

/** A node where every contract answers the same way. */
function node(answer: (question: Question, to: Address) => Hex) {
  const sizes: number[] = [];
  const ask: Ask = (_, params, read) => {
    const [{ data }] = params as [{ data: Hex }];
    const { args } = decodeFunctionData({ abi: multicall3Abi, data });
    const calls = args[0] as readonly { target: Address; callData: Hex }[];
    sizes.push(calls.length);
    const result = calls.map(({ target, callData }) => ({
      success: true,
      returnData: answer(decodeFunctionData({ abi: erc721Abi, data: callData }), target),
    }));
    const functionName = 'aggregate3';
    const all = encodeFunctionResult({ abi: multicall3Abi, functionName, result });
    return Promise.resolve(read(all));
  };
  return { ask, sizes };
}
const item = (id: string, contract: Address = ALBUM) =>
  ({ contract, id, standard: 'erc721' }) as const;

describe('who may move NFTs', () => {
  test('is asked in several parts if there is much to ask', async () => {
    const { ask, sizes } = node(({ functionName }) =>
      functionName === 'ownerOf' ? padHex(ME) : word(0n),
    );
    const items = Array.from({ length: 700 }, (_, at) => item(String(at)));
    const operators = [MARKET, THIEF, MARKET] as const;
    expect(await findNftPermissions(ask, ME, { items, collections: [], operators })).toEqual([]);
    // One collection with two addresses that could move it, and every item.
    expect(sizes).toEqual([300, 300, 102]);
  });

  test('names each only once, in the order of the collections', async () => {
    const { ask } = node(({ functionName, args }) =>
      word(functionName === 'isApprovedForAll' && args[1] === MARKET ? 1n : 0n),
    );
    const items = [item('1'), { ...item('9', STAMPS), standard: 'erc1155' as const }, item('2')];
    const found = await findNftPermissions(ask, ME, {
      items,
      collections: [STAMPS],
      operators: [THIEF, MARKET],
    });
    expect(found).toEqual([
      { contract: STAMPS, id: null, operator: MARKET },
      { contract: ALBUM, id: null, operator: MARKET },
    ]);
  });

  test('is not asked for a single item that can exist several times', async () => {
    const asked: string[] = [];
    const { ask } = node(({ functionName }) => {
      asked.push(functionName);
      return word(0n);
    });
    const items = [{ ...item('9', STAMPS), standard: 'erc1155' as const }];
    await findNftPermissions(ask, ME, { items, collections: [], operators: [MARKET] });
    expect(asked).toEqual(['isApprovedForAll']);
  });

  test.each<[string, Hex]>([
    ['nothing', '0x'],
    ['too little', '0x01'],
    ['a number that means neither yes nor no', word(2n ** 255n)],
  ])('is unknown if a contract answers with %s', async (_, answer) => {
    const { ask } = node(() => answer);
    const suspicion = { items: [item('1')], collections: [], operators: [MARKET] } as const;
    expect(await findNftPermissions(ask, ME, suspicion)).toEqual([]);
  });

  test('is an error if nobody answers, because an empty list would sound safe', async () => {
    const ask: Ask = () => Promise.reject(new Error('Nobody answers.'));
    const suspicion = { items: [item('1')], collections: [], operators: [MARKET] } as const;
    await expect(findNftPermissions(ask, ME, suspicion)).rejects.toThrow('Nobody answers.');
  });
});

describe('the marketplaces', () => {
  test.each([1, 10, 56, 137, 8453, 42161, 11155111, 31337])(
    'on network %d are real addresses, each only once',
    (chainId) => {
      const all = marketplacesOn(chainId);
      expect(all.map(({ address }) => getAddress(address))).toEqual(all.map((one) => one.address));
      expect(new Set(all.map(({ address }) => address)).size).toBe(all.length);
      expect(all.filter(({ isBroken }) => isBroken).map(({ address }) => address)).toEqual([
        '0x9A1D00bEd7CD04BCDA516d721A596eb22Aac6834',
        '0x9a1D00000000fC540e2000560054812452eB5366',
      ]);
    },
  );

  test('of one network are not looked for on another', () => {
    const names = (chainId: number) => new Set(marketplacesOn(chainId).map(({ name }) => name));
    expect([...names(1)]).toEqual(expect.arrayContaining(['OpenSea', 'Blur', 'LooksRare', 'X2Y2']));
    expect(names(10).has('Blur')).toBe(false);
  });
});
