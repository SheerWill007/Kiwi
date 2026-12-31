import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

import type { NftPermissionsView, NftsView, NftView, OtherCollection } from '../protocol.ts';
import { type Handlers, type InTurn, Later } from './requests.ts';
import { changePart, readPart } from './settings.ts';

type NftRequests = Pick<
  Handlers,
  | 'addNfts'
  | 'chooseCollection'
  | 'findNfts'
  | 'getNft'
  | 'getNftPermissions'
  | 'getNftPicture'
  | 'getNfts'
  | 'removeNft'
>;

interface Needs {
  readonly connections: sdk.Connections;
  /** The open wallet, or an error if it is locked. */
  readonly requireOpen: () => Promise<core.OpenWallet>;
  /** Changes the wallet and stores it. */
  readonly update: (change: (wallet: core.OpenWallet) => Promise<core.OpenWallet>) => Promise<null>;
  /** Asks the optional server something about this account, as long as it is the one in use. */
  readonly asAccount: <T>(
    inTurn: InTurn,
    ask: (services: sdk.Services, session: sdk.ServicesSession) => Promise<T>,
    who: string,
  ) => Promise<T>;
}

/** Whole pages can be nothing but advertising. Kiwi goes on until there is something to show, but not forever. */
const MOST_PAGES = 5;
/** Each item takes a question of its own, so the others go by the name of their collection. */
const MOST_WORDS = 10;

const NO_WORDS: sdk.OwnWords = { name: '', description: '', traits: [] };

interface Page {
  readonly nfts: readonly sdk.ServedNft[];
  readonly next: string | null;
  readonly source: NftsView['source'];
}

/**
 * NFTs. A server can say what there is, and the user can add something by hand. Whether it is really theirs, only the
 * blockchain says, and Kiwi asks it before anything gets into the gallery.
 */
export function nftRequests({ connections, requireOpen, update, asAccount }: Needs): NftRequests {
  /** The account and the network in use, and what the user has said about NFTs there. */
  async function here() {
    const view = await core.viewWallet(await requireOpen());
    const networks = readPart(view, 'networks');
    const network = sdk.findNetwork(networks, networks.selected);
    const { server, sessions } = readPart(view, 'services');
    const { chainId } = network;
    const settings = readPart(view, 'nfts');
    return {
      chainId,
      account: view.selected,
      ask: connections.to(network),
      isConnected: server !== null && sessions[view.selected] !== undefined,
      added: sdk.listAddedNfts(settings, chainId),
      allowed: sdk.allowedIn(readPart(view, 'activity'), chainId, view.selected),
      choiceFor: (contract: sdk.Nft['contract']) => sdk.choiceFor(settings, chainId, contract),
    };
  }
  type Here = Awaited<ReturnType<typeof here>>;

  const change = async (how: (settings: sdk.NftSettings, chainId: number) => sdk.NftSettings) => {
    const { chainId } = await here();
    return update((wallet) => changePart(wallet, 'nfts', (settings) => how(settings, chainId)));
  };

  /** What the server has been asked and not answered yet. Two windows often want the same at the same moment. */
  const waiting = new Map<string, Promise<Page>>();

  /** What the server has found. A problem there must not keep anybody from what they have added themselves. */
  function askServer(inTurn: InTurn, place: Here, page: string): Promise<Page> {
    if (!place.isConnected) return Promise.resolve({ nfts: [], next: null, source: 'off' });
    const key = [place.account, place.chainId, page].join(' ');
    const asked = waiting.get(key) ?? load(inTurn, place, page).finally(() => waiting.delete(key));
    waiting.set(key, asked);
    return asked;
  }
  async function load(inTurn: InTurn, { account, chainId }: Here, page: string): Promise<Page> {
    const nothing = { nfts: [], next: null };
    try {
      const found = await asAccount(
        inTurn,
        (services, session) => services.nfts(session, chainId, page === '' ? undefined : page),
        account,
      );
      if (!found) return { ...nothing, source: 'unsupported' };
      return { nfts: found.nfts, next: found.next, source: found.isCurrent ? 'server' : 'earlier' };
    } catch (error) {
      if (!(error instanceof sdk.ServicesError)) throw error;
      return { ...nothing, source: 'failed' };
    }
  }

  /** Goes from page to page until there is enough, or no more. */
  async function search(
    inTurn: InTurn,
    place: Here,
    page: string,
    isEnough: (nfts: Page['nfts']) => boolean,
  ): Promise<Page> {
    let found = await askServer(inTurn, place, page);
    for (let asked = 1; asked < MOST_PAGES; asked += 1) {
      if (found.next === null || isEnough(found.nfts)) break;
      const more = await askServer(inTurn, place, found.next);
      // What is there already stays, and the user can try to go on from here.
      if (more.source === 'failed') break;
      found = { ...more, nfts: [...found.nfts, ...more.nfts] };
    }
    return found;
  }

  /** Looks at a collection, and at the items there that the account owns. */
  async function find({ ask, account }: Here, address: string, number: string) {
    const collection = await sdk.lookUpCollection(ask, address);
    const { contract, standard, canList } = collection;
    const wantsAll = number.trim() === '';
    if (wantsAll && !canList) {
      throw new sdk.TransferError(
        'nft-id',
        'This collection cannot list what you own, so Kiwi needs the number of the item.',
      );
    }
    const ids = wantsAll
      ? await sdk.listOwnNfts(ask, account, collection)
      : [sdk.readNftId(number)];
    const all = ids.map((id) => ({ contract, id, standard }));
    const amounts = await sdk.countOwned(ask, account, all);
    const owned = all.flatMap((nft, at) => {
      const amount = amounts[at] ?? 0n;
      return amount > 0n ? [{ ...nft, amount }] : [];
    });
    if (owned.length === 0) {
      throw wantsAll
        ? new sdk.TransferError('nft', 'This account owns nothing from this collection.')
        : new sdk.TransferError('nft-id', 'This account does not own the item with this number.');
    }
    const words = await Promise.all(owned.slice(0, MOST_WORDS).map((nft) => sdk.askNft(ask, nft)));
    const name = sdk.hideWebAddresses(collection.name);
    return {
      contract,
      name,
      items: owned.map(({ amount, ...item }, at) => {
        const nft = {
          ...item,
          name: sdk.hideWebAddresses(words[at]?.name ?? ''),
          collection: name,
        };
        return { nft, amount };
      }),
    };
  }

  return {
    async getNfts({ page }) {
      const place = await here();
      return new Later(async (inTurn): Promise<NftsView> => {
        const isSomething = (nfts: Page['nfts']) => nfts.some((nft) => isWanted(place, nft));
        const { nfts: served, next, source } = await search(inTurn, place, page, isSomething);
        // What was added by hand comes first. The server may know some of it as well, and then it knows more.
        const byHand = page === '' ? place.added : [];
        const all = [
          ...byHand
            .filter((nft) => !served.some(isSame(nft)))
            .map((nft) => ({ ...NO_WORDS, ...nft, isKnown: false, hasPicture: false })),
          ...served,
        ];
        const shown = all.filter((nft) => isWanted(place, nft) || place.added.some(isSame(nft)));
        const amounts = await sdk.countOwned(place.ask, place.account, shown);
        return {
          // Without what is sold, given away, or was never there in the first place.
          nfts: shown.flatMap((nft, at) => {
            const amount = amounts[at] ?? 0n;
            return amount > 0n ? [view(place, nft, amount)] : [];
          }),
          others: gather(
            place,
            served.filter((nft) => !isWanted(place, nft)),
          ),
          next,
          source,
        };
      });
    },
    async getNft({ contract, id }) {
      const { ask, account } = await here();
      return new Later(async () => {
        const collection = await sdk.lookUpCollection(ask, contract);
        const nft = { ...collection, id: sdk.readNftId(id) };
        const [[amount = 0n], words] = await Promise.all([
          sdk.countOwned(ask, account, [nft]),
          sdk.askNft(ask, nft),
        ]);
        return {
          amount: amount.toString(),
          total: collection.total === null ? null : collection.total.toString(),
          words: words ? withoutAddresses(words) : null,
        };
      });
    },
    async getNftPermissions() {
      const place = await here();
      const { ask, account, chainId, added, allowed } = place;
      return new Later(async (inTurn): Promise<NftPermissionsView> => {
        const { nfts: served, source } = await search(inTurn, place, '', () => false);
        // Collections that only want to be noticed can say anything about permissions as well.
        const items = [...added, ...served.filter((nft) => isWanted(place, nft))];
        const collections = [...new Set([...items, ...allowed].map(({ contract }) => contract))];
        const marketplaces = sdk.marketplacesOn(chainId);
        const operators = [...marketplaces, ...allowed].map((one) =>
          'operator' in one ? one.operator : one.address,
        );
        const found = await sdk.findNftPermissions(ask, account, { items, collections, operators });
        const named = [...new Set(found.map(({ contract }) => contract))];
        // Nothing depends on the names, so a problem there costs only them.
        const names = await sdk.nameCollections(ask, named).catch(() => new Map<string, string>());
        const permissions = found.map(({ contract, id, operator }) => {
          const known = marketplaces.find(({ address }) => address === operator);
          const name = names.get(contract) ?? items.find(isFrom(contract))?.collection ?? '';
          return {
            contract,
            collection: sdk.hideWebAddresses(name),
            id: id ?? '',
            operator,
            marketplace: known?.name ?? null,
            isBroken: known?.isBroken ?? false,
          };
        });
        return {
          permissions: permissions.sort((one, other) => rank(one) - rank(other)),
          collections: collections.length,
          marketplaces: [...new Set(marketplaces.map(({ name }) => name))],
          source,
        };
      });
    },
    async getNftPicture({ contract, id, isLarge }) {
      const { account, chainId } = await here();
      return new Later(async (inTurn) => {
        const nft = { contract: sdk.checkRecipient(contract), id: sdk.readNftId(id) };
        const picture = await asAccount(
          inTurn,
          (services, session) => services.nftPicture(session, chainId, nft, isLarge),
          account,
        );
        return picture && encode(picture);
      });
    },

    async findNfts({ contract, id }) {
      const place = await here();
      return new Later(async () => {
        const { contract: address, name, items } = await find(place, contract, id);
        return {
          contract: address,
          collection: name,
          nfts: items.map(({ nft, amount }) => ({
            id: nft.id,
            name: nft.name,
            amount: amount.toString(),
          })),
        };
      });
    },
    async addNfts({ contract, id }) {
      const place = await here();
      return new Later(async (inTurn) => {
        const { items } = await find(place, contract, id);
        const added = items.map(({ nft }) => nft);
        return inTurn(() =>
          update((wallet) =>
            changePart(wallet, 'nfts', (settings) => sdk.addNfts(settings, place.chainId, added)),
          ),
        );
      });
    },
    removeNft: ({ contract, id }) =>
      change((settings, chainId) => {
        const nft = { contract: sdk.checkRecipient(contract), id: sdk.readNftId(id) };
        return sdk.removeNft(settings, chainId, nft);
      }),
    chooseCollection: ({ contract, isShown }) =>
      change((settings, chainId) =>
        sdk.chooseCollection(settings, chainId, sdk.checkRecipient(contract), isShown),
      ),
  };
}

const isFrom = (contract: string) => (nft: sdk.NftPlace) => nft.contract === contract;
/** What is most dangerous comes first. */
const rank = ({ isBroken, id }: { readonly isBroken: boolean; readonly id: string }) =>
  isBroken ? 0 : id === '' ? 1 : 2;

const isSame = (one: sdk.NftPlace) => (other: sdk.NftPlace) =>
  one.contract === other.contract && one.id === other.id;

interface Choices {
  readonly choiceFor: (contract: sdk.Nft['contract']) => boolean | undefined;
}

/** Whether a collection belongs into the gallery. The user's own word counts more than what others say. */
const isWanted = ({ choiceFor }: Choices, { contract, isKnown }: sdk.ServedNft): boolean =>
  choiceFor(contract) ?? isKnown;

/** Scammers write them into everything that a wallet shows. */
const withoutAddresses = ({ name, description, traits }: sdk.OwnWords): sdk.OwnWords => ({
  name: sdk.hideWebAddresses(name),
  description: sdk.hideWebAddresses(description),
  traits: traits.map((trait) => ({
    name: sdk.hideWebAddresses(trait.name),
    value: sdk.hideWebAddresses(trait.value),
  })),
});

const view = (choices: Choices, nft: sdk.ServedNft, amount: bigint): NftView => ({
  ...nft,
  ...(nft.isKnown
    ? {}
    : { ...withoutAddresses(nft), collection: sdk.hideWebAddresses(nft.collection) }),
  amount: amount.toString(),
  isAdded: !isWanted(choices, nft),
});

/** Turns items that stay out of the gallery into a list of their collections. */
function gather({ choiceFor }: Choices, nfts: readonly sdk.ServedNft[]): OtherCollection[] {
  return [...new Set(nfts.map(({ contract }) => contract))].map((contract) => {
    const items = nfts.filter((nft) => nft.contract === contract);
    const name = items.map((nft) => nft.collection || nft.name).find((text) => text !== '') ?? '';
    return {
      contract,
      name: sdk.hideWebAddresses(name),
      count: items.length,
      isHidden: choiceFor(contract) === false,
    };
  });
}

/** Messages between the service worker and the pages only know text. */
function encode(file: Uint8Array): string {
  const size = 0x8000;
  let text = '';
  for (let at = 0; at < file.length; at += size) {
    text += String.fromCharCode(...file.subarray(at, at + size));
  }
  return btoa(text);
}
