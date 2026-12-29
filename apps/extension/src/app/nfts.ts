import { useEffect, useState } from 'react';

import type { NftsView, NftView, OtherCollection } from '../protocol.ts';
import { usePlace } from './answers.ts';
import { send } from './client.ts';
import { useWallet } from './wallet.ts';

/** The number of an item. Some have 78 digits, and then only both ends fit. */
export const shortId = (id: string) => (id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-6)}` : id);

/** How many there are. Some contracts hand out numbers that are just as long. */
export const shortCount = (count: string) =>
  count.length > 14 ? shortId(count) : BigInt(count).toLocaleString('en');

/** What to call an item. Many only have a number. */
export const nameItem = ({ name, collection, id }: Pick<NftView, 'name' | 'collection' | 'id'>) =>
  name || `${collection || 'Item'} #${shortId(id)}`;

export const keyOf = ({ contract, id }: Pick<NftView, 'contract' | 'id'>) => `${contract} ${id}`;

/** The item that the user has opened. Nobody can link to one, because the browser history would keep that. */
export function useChosenNft(): NftView | undefined {
  const place = usePlace();
  return useWallet(({ chosen }) => (chosen?.place === place ? chosen.nft : undefined));
}

const sum = (numbers: readonly number[]) => numbers.reduce((total, number) => total + number, 0);
export const countItems = (others: readonly OtherCollection[]) =>
  sum(others.map(({ count }) => count));
const sizeOf = (pages: readonly NftsView[]) =>
  sum(pages.map(({ nfts, others }) => nfts.length + countItems(others)));

/** Puts several pages into one gallery. */
export function mergePages(pages: readonly NftsView[]) {
  const nfts = new Map<string, NftView>();
  // What the user has added is at the beginning. If a later page knows more about it, it stays there.
  for (const nft of pages.flatMap((page) => page.nfts)) nfts.set(keyOf(nft), nft);
  const others = new Map<string, OtherCollection>();
  for (const one of pages.flatMap((page) => page.others)) {
    const count = one.count + (others.get(one.contract)?.count ?? 0);
    others.set(one.contract, { ...one, count });
  }
  return { nfts: [...nfts.values()], others: [...others.values()] };
}

/** Loads the gallery from its beginning, until there is as much of it as before. */
async function load(size: number, isWanted: () => boolean): Promise<NftsView[]> {
  const pages: NftsView[] = [];
  let next: string | null = '';
  while (next !== null && isWanted()) {
    const page: NftsView = await send('getNfts', { page: next });
    // All of what was there a moment ago is better than a part of it.
    if (page.source === 'failed' && size > 0) throw new Error('The server does not answer.');
    pages.push(page);
    next = sizeOf(pages) < size ? page.next : null;
  }
  return pages;
}

interface Gallery {
  /** Absent until there is a first answer. */
  readonly nfts: readonly NftView[] | undefined;
  /** What is not in the gallery. */
  readonly others: readonly OtherCollection[];
  readonly source: NftsView['source'] | undefined;
  /** Whether the last attempt brought nothing, so that this may be out of date. */
  readonly hasFailed: boolean;
  readonly loadMore: (() => Promise<void>) | undefined;
}

/**
 * The NFTs of the account in use on the network in use. They stay while the user looks at one of them, and Kiwi asks
 * again whenever something has changed in the wallet.
 */
export function useGallery(): Gallery {
  const place = usePlace();
  const state = useWallet((store) => store.state);
  const pages = useWallet(({ gallery }) => (gallery?.place === place ? gallery.pages : undefined));
  const [failed, setFailed] = useState<string>();

  useEffect(() => {
    let isCurrent = true;
    const { gallery } = useWallet.getState();
    const before = gallery?.place === place ? gallery.pages : [];
    load(sizeOf(before), () => isCurrent).then(
      (found) => {
        if (!isCurrent) return;
        setFailed(undefined);
        useWallet.setState({ gallery: { place, pages: found } });
      },
      () => {
        if (isCurrent) setFailed(place);
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [place, state]);

  const next = pages?.at(-1)?.next ?? null;
  return {
    ...(pages ? mergePages(pages) : { nfts: undefined, others: [] }),
    source: pages?.[0]?.source,
    hasFailed: failed === place,
    loadMore:
      next === null
        ? undefined
        : async () => {
            const page = await send('getNfts', { page: next });
            if (page.source === 'failed') {
              throw new Error('The server does not answer. Please try again later.');
            }
            useWallet.setState(({ gallery }) =>
              // It would not fit to anything else.
              gallery?.pages === pages && gallery
                ? { gallery: { place, pages: [...gallery.pages, page] } }
                : {},
            );
          },
  };
}
