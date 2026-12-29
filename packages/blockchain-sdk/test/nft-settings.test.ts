import type { Address } from '@kiwi-wallet/shared-types';
import { getAddress } from 'viem';
import { describe, expect, test } from 'vitest';

import {
  addNfts,
  chooseCollection,
  choiceFor,
  listAddedNfts,
  type NftSettings,
  readNftSettings,
  removeNft,
} from '../src/nft-settings.ts';
import type { Nft } from '../src/nfts.ts';

const CARDS = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const STAMPS = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const nft = (id: string, contract: Address = CARDS): Nft => ({
  contract,
  id,
  standard: 'erc721',
  name: `Card ${id}`,
  collection: 'Kiwi Cards',
});
const collection = (at: number) => getAddress(`0x${(0x1000 + at).toString(16).padStart(40, 'b')}`);

describe('NFTs that were added by hand', () => {
  const settings = addNfts({}, 1, [nft('1'), nft('2')]);

  test('belong to one network, and are there only once', () => {
    const again = addNfts(settings, 1, [{ ...nft('1'), name: 'Renamed' }, nft('1', STAMPS)]);
    expect(listAddedNfts(again, 1).map(({ name, contract }) => [name, contract])).toEqual([
      ['Card 2', CARDS],
      ['Renamed', CARDS],
      ['Card 1', STAMPS],
    ]);
    expect(listAddedNfts(again, 10)).toEqual([]);
  });

  test('can be taken off the list again', () => {
    const left = removeNft(settings, 1, { contract: CARDS, id: '1' });
    expect(listAddedNfts(left, 1)).toEqual([nft('2')]);
    expect(removeNft(left, 1, { contract: STAMPS, id: '2' })).toEqual(left);
  });

  test('have a limit', () => {
    const many = Array.from({ length: 200 }, (_, at) => nft(String(at)));
    const full = addNfts({}, 1, many);
    expect(() => addNfts(full, 1, [nft('200')])).toThrow(/200 NFTs/);
    // One that is already there does not count twice.
    expect(listAddedNfts(addNfts(full, 1, [nft('7')]), 1)).toHaveLength(200);
  });
});

describe('what the user thinks of a collection', () => {
  test('is known only if they have said something', () => {
    const settings = chooseCollection(chooseCollection({}, 1, CARDS, true), 1, STAMPS, false);
    expect(choiceFor(settings, 1, CARDS)).toBe(true);
    expect(choiceFor(settings, 1, STAMPS)).toBe(false);
    expect(choiceFor(settings, 10, CARDS)).toBeUndefined();
    expect(choiceFor(settings, 1, collection(1))).toBeUndefined();
    expect(choiceFor(chooseCollection(settings, 1, CARDS, false), 1, CARDS)).toBe(false);
  });

  test('counts for all of it: hiding also takes away what was added by hand', () => {
    const added = addNfts({}, 1, [nft('1'), nft('2'), nft('1', STAMPS)]);
    expect(listAddedNfts(chooseCollection(added, 1, CARDS, true), 1)).toHaveLength(3);
    const hidden = chooseCollection(added, 1, CARDS, false);
    expect(listAddedNfts(hidden, 1)).toEqual([nft('1', STAMPS)]);
    // What somebody adds after that is there, although the rest stays hidden.
    const again = addNfts(hidden, 1, [nft('2')]);
    expect(choiceFor(again, 1, CARDS)).toBe(false);
    expect(readNftSettings(JSON.parse(JSON.stringify(again)))).toEqual(again);
    expect(listAddedNfts(again, 1)).toContainEqual(nft('2'));
  });

  test('does not grow forever, and forgets the oldest first', () => {
    let settings: NftSettings = {};
    for (let at = 0; at < 501; at++) settings = chooseCollection(settings, 1, collection(at), true);
    expect(choiceFor(settings, 1, collection(0))).toBeUndefined();
    expect(choiceFor(settings, 1, collection(1))).toBe(true);
    expect(choiceFor(settings, 1, collection(500))).toBe(true);
  });
});

describe('stored settings', () => {
  test('are read back as they were', () => {
    const settings = chooseCollection(addNfts({}, 137, [nft('1')]), 137, STAMPS, false);
    expect(readNftSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
  });

  test('lose only what cannot be read', () => {
    const broken = [
      null,
      'x',
      { ...nft('1'), id: 'one' },
      { ...nft('1'), id: 1 },
      { ...nft('1'), contract: '0x' },
      { ...nft('1'), standard: 'erc20' },
      { ...nft('1'), name: {} },
    ];
    const stored = {
      1: {
        added: [...broken, { ...nft('2'), name: 'Card\u202e 2' }],
        choices: { x: true, [CARDS]: 1 },
      },
    };
    expect(readNftSettings(stored)).toEqual({ 1: { added: [nft('2')], choices: {} } });
    expect(() => readNftSettings(null)).toThrow(TypeError);
    expect(() => readNftSettings({ 1: 'x' })).toThrow(TypeError);
  });
});
