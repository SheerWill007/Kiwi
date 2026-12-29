import type { Address } from '@kiwi-wallet/shared-types';
import { getAddress, isAddress } from 'viem';

import { TransferError } from './errors.ts';
import { MAX_NFT_NAME } from './nft-metadata.ts';
import { MAX_COLLECTION_NAME, type Nft, type NftPlace } from './nfts.ts';
import { cleanText } from './tokens.ts';

/** What the user has decided about the NFTs of one network. */
interface NetworkNfts {
  /** Added by hand. Kiwi shows them whether anybody else knows about them or not. */
  readonly added: readonly Nft[];
  /** Collections that the user wants to see, or does not, whatever a server says about them. */
  readonly choices: Readonly<Record<Address, boolean>>;
}

/** By chain ID. The functions here take it and return a changed copy. */
export type NftSettings = Readonly<Record<string, NetworkNfts>>;

const NONE: NetworkNfts = { added: [], choices: {} };
/** All of it is encrypted again after every change, so it must not grow forever. */
const MAX_ADDED = 200;
const MAX_CHOICES = 500;

const isSame = (one: NftPlace, other: NftPlace) =>
  one.contract === other.contract && one.id === other.id;

export const listAddedNfts = (settings: NftSettings, chainId: number): readonly Nft[] =>
  (settings[String(chainId)] ?? NONE).added;

/** What the user has said about a collection, or `undefined` if they have said nothing. */
export function choiceFor(
  settings: NftSettings,
  chainId: number,
  contract: Address,
): boolean | undefined {
  const { choices } = settings[String(chainId)] ?? NONE;
  return Object.hasOwn(choices, contract) ? choices[contract] : undefined;
}

export function addNfts(settings: NftSettings, chainId: number, nfts: readonly Nft[]): NftSettings {
  const { added, choices } = settings[String(chainId)] ?? NONE;
  const others = added.filter((one) => !nfts.some((nft) => isSame(one, nft)));
  const all = [...others, ...nfts];
  if (all.length > MAX_ADDED) {
    throw new TransferError('nft', `You can add ${String(MAX_ADDED)} NFTs per network.`);
  }
  return { ...settings, [String(chainId)]: { added: all, choices } };
}

export function removeNft(settings: NftSettings, chainId: number, nft: NftPlace): NftSettings {
  const { added, choices } = settings[String(chainId)] ?? NONE;
  const left = added.filter((one) => !isSame(one, nft));
  return { ...settings, [String(chainId)]: { added: left, choices } };
}

/** Shows a collection in the gallery, or none of it any more, not even what was added by hand. */
export function chooseCollection(
  settings: NftSettings,
  chainId: number,
  contract: Address,
  isShown: boolean,
): NftSettings {
  const { added, choices } = settings[String(chainId)] ?? NONE;
  const left = isShown ? added : added.filter((nft) => nft.contract !== contract);
  const others = Object.entries(choices).filter(([one]) => one !== contract);
  // The oldest choice goes first.
  const kept = [...others, [contract, isShown] as const].slice(-MAX_CHOICES);
  return { ...settings, [String(chainId)]: { added: left, choices: Object.fromEntries(kept) } };
}

/** Reads settings that were stored earlier, and leaves out what cannot be read. */
export function readNftSettings(value: unknown): NftSettings {
  let settings: NftSettings = {};
  for (const [id, stored] of Object.entries(asObject(value))) {
    const chainId = Number(id);
    const { added, choices } = asObject(stored);
    // First, because something can be added from a collection that is hidden otherwise.
    for (const [contract, isShown] of Object.entries(asObject(choices))) {
      if (!isAddress(contract) || typeof isShown !== 'boolean') continue;
      settings = chooseCollection(settings, chainId, getAddress(contract), isShown);
    }
    const nfts = Array.isArray(added) ? added.flatMap((item) => readNft(item) ?? []) : [];
    settings = addNfts(settings, chainId, nfts.slice(0, MAX_ADDED));
  }
  return settings;
}

function readNft(value: unknown): Nft | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { contract, id, standard, name, collection } = value as Record<string, unknown>;
  if (typeof contract !== 'string' || !isAddress(contract)) return undefined;
  if (typeof id !== 'string' || !/^\d{1,78}$/.test(id)) return undefined;
  if (standard !== 'erc721' && standard !== 'erc1155') return undefined;
  if (typeof name !== 'string' || typeof collection !== 'string') return undefined;
  return {
    contract: getAddress(contract),
    id,
    standard,
    name: cleanText(name, MAX_NFT_NAME),
    collection: cleanText(collection, MAX_COLLECTION_NAME),
  };
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('These NFT settings cannot be read.');
  }
  return value as Record<string, unknown>;
}
