import type { Address } from '@kiwi-wallet/shared-types';
import {
  decodeFunctionResult,
  encodeFunctionData,
  erc1155Abi,
  erc721Abi,
  getAddress,
  isAddress,
} from 'viem';

import type { Ask } from './connections.ts';
import { type Call, readContracts } from './contracts.ts';
import { findEffects } from './effects.ts';
import { TransferError } from './errors.ts';
import { type OwnWords, readOwnWords } from './nft-metadata.ts';
import { checkRecipient } from './recipient.ts';
import { cleanText } from './tokens.ts';
import { type Place, prepareCall, type Priced } from './transfer.ts';

// NFTs as the blockchain knows them. Whoever made a collection wrote its contract, so everything that it says is only
// shown, and whose an item is gets asked again whenever it matters.

/** In ERC-721 every item exists once. In ERC-1155 there can be any number of the same. */
export type NftStandard = 'erc721' | 'erc1155';

export interface NftPlace {
  readonly contract: Address;
  /** A whole number with up to 78 digits. */
  readonly id: string;
}

export interface Nft extends NftPlace {
  readonly standard: NftStandard;
  /** What it calls itself, or nothing. Anybody can make an NFT with any name. */
  readonly name: string;
  readonly collection: string;
}

export const MAX_COLLECTION_NAME = 60;
/** More than this at once would be too much for one question. */
const MOST_LISTED = 50;
const LARGEST = 2n ** 256n - 1n;

const IS_ERC721 = '0x80ac58cd';
const IS_ERC1155 = '0xd9b67a26';
const CAN_LIST = '0x780e9d63';

/** Reads the number of an item as people write it, and returns it without anything around it. */
export function readNftId(input: string): string {
  const text = input.trim().replace(/^#/, '');
  const isNumber = /^\d{1,78}$/.test(text) || /^0x[0-9a-f]{1,64}$/i.test(text);
  const id = isNumber ? BigInt(text) : undefined;
  if (id === undefined || id > LARGEST) {
    throw new TransferError('nft-id', 'This is not the number of an item. It has only digits.');
  }
  return id.toString();
}

const askName = (to: Address, functionName: 'name' | 'symbol'): Call<string> => ({
  to,
  data: encodeFunctionData({ abi: erc721Abi, functionName }),
  read: (data) =>
    cleanText(decodeFunctionResult({ abi: erc721Abi, functionName, data }), MAX_COLLECTION_NAME),
});

/** What collections call themselves. One that says nothing is missing. */
export async function nameCollections(
  ask: Ask,
  contracts: readonly Address[],
): Promise<Map<Address, string>> {
  const names = await readContracts(
    ask,
    contracts.map((contract) => askName(contract, 'name')),
  );
  return new Map(
    contracts.flatMap((contract, at) => {
      const name = names[at];
      return name ? [[contract, name] as const] : [];
    }),
  );
}

export interface Collection {
  readonly contract: Address;
  readonly standard: NftStandard;
  readonly name: string;
  /** How many items there are, if the contract says so. */
  readonly total: bigint | null;
  /** Whether the contract can say what an account owns. Many cannot. */
  readonly canList: boolean;
}

/** Asks a contract whether it is a collection of NFTs, and what it is called. */
export async function lookUpCollection(ask: Ask, input: string): Promise<Collection> {
  const text = input.trim();
  if (!isAddress(text, { strict: false })) {
    throw new TransferError('nft', 'This is not the address of a collection. It starts with 0x.');
  }
  const contract = getAddress(text);
  const supports = (id: typeof IS_ERC721 | typeof IS_ERC1155 | typeof CAN_LIST): Call<boolean> => ({
    to: contract,
    data: encodeFunctionData({ abi: erc721Abi, functionName: 'supportsInterface', args: [id] }),
    read: (data) => {
      return decodeFunctionResult({ abi: erc721Abi, functionName: 'supportsInterface', data });
    },
  });
  const askTotal: Call<bigint> = {
    to: contract,
    data: encodeFunctionData({ abi: erc721Abi, functionName: 'totalSupply' }),
    read: (data) => decodeFunctionResult({ abi: erc721Abi, functionName: 'totalSupply', data }),
  };
  const answers = await readContracts<boolean | string | bigint>(ask, [
    supports(IS_ERC721),
    supports(IS_ERC1155),
    supports(CAN_LIST),
    askName(contract, 'name'),
    askName(contract, 'symbol'),
    askTotal,
  ]);
  const [isUnique, isMany, canList, name, symbol, total] = answers;
  if (isUnique !== true && isMany !== true) {
    throw new TransferError('nft', 'There is no collection of NFTs at this address here.');
  }
  return {
    contract,
    standard: isUnique === true ? 'erc721' : 'erc1155',
    name: String(name ?? '') || String(symbol ?? ''),
    // In ERC-1155, a number like this would mean something else.
    total: isUnique === true && typeof total === 'bigint' ? total : null,
    canList: isUnique === true && canList === true,
  };
}

/** The numbers of the items that an account owns. Only for a collection that can list them. */
export async function listOwnNfts(
  ask: Ask,
  account: Address,
  { contract }: Pick<Collection, 'contract'>,
): Promise<string[]> {
  const [count] = await readContracts(ask, [
    {
      to: contract,
      data: encodeFunctionData({ abi: erc721Abi, functionName: 'balanceOf', args: [account] }),
      read: (data) => decodeFunctionResult({ abi: erc721Abi, functionName: 'balanceOf', data }),
    },
  ]);
  const functionName = 'tokenOfOwnerByIndex';
  const wanted = Number(count === null || count === undefined ? 0n : smaller(count, MOST_LISTED));
  const ids = await readContracts(
    ask,
    Array.from({ length: wanted }, (_, at) => ({
      to: contract,
      data: encodeFunctionData({ abi: erc721Abi, functionName, args: [account, BigInt(at)] }),
      read: (data) => decodeFunctionResult({ abi: erc721Abi, functionName, data }),
    })),
  );
  return ids.flatMap((id) => (id === null ? [] : [id.toString()]));
}

const smaller = (one: bigint, other: number) => (one < BigInt(other) ? one : BigInt(other));

type Known = Pick<Nft, 'contract' | 'id' | 'standard'>;

/** How many of each an account owns right now. What a contract does not confirm does not count. */
export async function countOwned(
  ask: Ask,
  account: Address,
  nfts: readonly Known[],
): Promise<bigint[]> {
  const amounts = await readContracts(
    ask,
    nfts.map(({ contract: to, id, standard }): Call<bigint> => {
      if (standard === 'erc1155') {
        const about = { abi: erc1155Abi, functionName: 'balanceOf' } as const;
        return {
          to,
          data: encodeFunctionData({ ...about, args: [account, BigInt(id)] }),
          read: (data) => decodeFunctionResult({ ...about, data }),
        };
      }
      const about = { abi: erc721Abi, functionName: 'ownerOf' } as const;
      return {
        to,
        data: encodeFunctionData({ ...about, args: [BigInt(id)] }),
        read: (data) => (decodeFunctionResult({ ...about, data }) === account ? 1n : 0n),
      };
    }),
  );
  return amounts.map((amount) => amount ?? 0n);
}

/**
 * What a contract itself says about an item. Most only name a web address, and Kiwi never opens one: whoever runs that
 * website would learn who looks at the item, and from where. Then this is `undefined`.
 */
export async function askNft(
  ask: Ask,
  { contract, id, standard }: Known,
): Promise<OwnWords | undefined> {
  const args = [BigInt(id)] as const;
  const [data, read] =
    standard === 'erc721'
      ? [
          encodeFunctionData({ abi: erc721Abi, functionName: 'tokenURI', args }),
          (answer: `0x${string}`) =>
            decodeFunctionResult({ abi: erc721Abi, functionName: 'tokenURI', data: answer }),
        ]
      : [
          encodeFunctionData({ abi: erc1155Abi, functionName: 'uri', args }),
          (answer: `0x${string}`) =>
            decodeFunctionResult({ abi: erc1155Abi, functionName: 'uri', data: answer }),
        ];
  // Some draw a large picture on the way. If that is too much for a server, there simply are no words.
  const [address] = await readContracts(ask, [{ to: contract, data, read }]).catch(() => [null]);
  return typeof address === 'string' ? readOwnWords(address) : undefined;
}

export interface PreparedNft extends Priced {
  /** Whether a server could try it out. Without that, nobody knows what the contract really does. */
  readonly isTried: boolean;
}

export interface NftWish {
  readonly from: Address;
  /** What the user typed. */
  readonly to: string;
  readonly nft: Known;
  /** A whole number. For an item that exists once, it is 1. */
  readonly amount: string;
}

/**
 * Prepares to send an item, or says why that cannot work. It is tried out first: if anything else would leave the
 * account on the way, Kiwi does not even offer it. `listed` are the tokens that the user knows.
 */
export async function prepareNftTransfer(
  ask: Ask,
  place: Place,
  { from, to, nft, amount: typed }: NftWish,
  nextNonce: number,
  listed: readonly Address[],
): Promise<PreparedNft> {
  const recipient = checkRecipient(to);
  const amount = readCount(typed);
  const [owned = 0n] = await countOwned(ask, from, [nft]);
  if (owned === 0n) throw new TransferError('not-enough', 'This item is not in your account.');
  if (amount > owned) {
    throw new TransferError('not-enough', `You have ${owned.toString()} of these.`);
  }
  const id = BigInt(nft.id);
  const data =
    nft.standard === 'erc721'
      ? encodeFunctionData({
          abi: erc721Abi,
          functionName: 'safeTransferFrom',
          args: [from, recipient, id],
        })
      : encodeFunctionData({
          abi: erc1155Abi,
          functionName: 'safeTransferFrom',
          args: [from, recipient, id, amount, '0x'],
        });
  const call = { from, to: nft.contract, value: 0n, data, leastGas: 0n, chainId: null };
  const priced = await prepareCall(ask, place, call, nextNonce);
  const effects = await findEffects(ask, priced.transaction, listed);
  if (!effects) return { ...priced, isTried: false };

  const isThis = (item: (typeof effects.items)[number]) =>
    item.collection === nft.contract && item.id === id && !item.isIncoming;
  const others = effects.items.filter((item) => !item.isIncoming && !isThis(item));
  const taken = effects.changes.filter((change) => change.amount < 0n);
  if (others.length + taken.length + effects.grants.length > 0) {
    throw new TransferError(
      'would-fail',
      'This collection would take more than the item, so Kiwi did not prepare it.',
    );
  }
  const sent = effects.items.filter(isThis).reduce((sum, item) => sum + item.amount, 0n);
  // Somebody who sends something to themselves sees nothing leave.
  if (sent !== amount && recipient !== from) {
    throw new TransferError(
      'would-fail',
      'The item would not reach the recipient. This collection may be a fake.',
    );
  }
  return { ...priced, isTried: true };
}

function readCount(typed: string): bigint {
  const text = typed.trim();
  const count = /^\d{1,78}$/.test(text) ? BigInt(text) : 0n;
  if (count === 0n) throw new TransferError('amount', 'Enter a whole number, at least 1.');
  return count;
}
