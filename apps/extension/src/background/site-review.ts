import * as sdk from '@kiwi-wallet/blockchain-sdk';
import type { Address } from '@kiwi-wallet/shared-types';
import type { TypedData } from '@kiwi-wallet/wallet-core';

import type { ChangeView, GrantView, SiteCaution, SiteReview } from '../protocol.ts';
import { aboutFee, aboutToken, NATIVE_DECIMALS } from './cautions.ts';
import type { ItemNames } from './storage.ts';

/** Where a website wants something to happen, and what the user knows there. */
export interface Place {
  readonly ask: sdk.Ask;
  readonly network: sdk.Network;
  readonly tokens: readonly sdk.TokenView[];
  /** The user's own accounts, and everybody they have sent something to. */
  readonly people: readonly Address[];
}

export type Findings = Omit<SiteReview, 'id'>;

/** Finds out what a transaction would do, whatever the website or the transaction says about it. */
export async function examineTransaction(
  place: Place,
  call: sdk.Call,
  nextNonce: number,
): Promise<{
  priced: sdk.Priced;
  token: sdk.TokenView | null;
  names?: ItemNames;
  findings: Findings;
}> {
  const { ask, network, tokens, people } = place;
  const listed = tokens.map(({ address }) => address);
  const priced = await sdk.prepareCall(ask, network, call, nextNonce);
  const { transaction, fee, highestFee } = priced;
  const effects = await sdk.findEffects(ask, transaction, listed);
  const isTried = effects !== null;
  const { changes, items, grants } = effects ?? sdk.statedEffects(transaction);

  const { kind, recipient, token, item, collection } = sdk.describeTransaction(transaction);
  // What the activity will be about.
  const contract = item?.contract ?? collection;
  const meaning = sdk.meaningOf(transaction);
  const named = await nameTokens(place, [
    token,
    ...[...changes, ...grants].map((one) => one.token),
  ]);
  const collections = await nameCollections(place, [
    ...(contract ? [contract] : []),
    ...items.map(({ collection }) => collection),
    ...collectionsIn(grants),
  ]);

  // Anybody can make a collection, so what it does when an item moves is as unknown as the rest.
  const isMystery =
    !isTried && ['call', 'create', 'release-item', 'transfer-item'].includes(meaning.kind);
  const isEmpty = changes.length + items.length === 0;
  // A contract can have permissions of its own kind, and then nothing here shows them.
  const isSilent = isTried && meaning.kind === 'call' && isEmpty && grants.length === 0;
  const cautions: SiteCaution[] = [
    ...(isMystery ? [{ kind: 'untried', isDangerous: true } as const] : []),
    ...(isSilent ? [{ kind: 'no-change', isDangerous: false } as const] : []),
    ...(await aboutGrants(ask, grants, named)),
    ...(meaning.kind === 'transfer' || meaning.kind === 'transfer-item'
      ? [
          ...sdk.compareRecipient(meaning.recipient, {
            people,
            tokens: meaning.kind === 'transfer' ? listed : [...listed, meaning.contract],
          }),
          ...(await sdk.inspectRecipient(ask, meaning.recipient)),
        ]
      : []),
    ...[...named.values()].flatMap((one) => aboutToken(one, network)),
    ...(items.some(({ isIncoming }) => isIncoming)
      ? [{ kind: 'unknown-collection', isDangerous: false } as const]
      : []),
    ...aboutFee(priced, network),
  ];
  return {
    priced,
    token: token && (named.get(token) ?? null),
    // Only the contract is asked. What an item calls itself would have to come from somewhere else.
    ...(contract && { names: { name: '', collection: collections.get(contract) ?? '' } }),
    findings: {
      transaction: {
        kind,
        recipient,
        fee: sdk.formatAmount(fee, NATIVE_DECIMALS),
        highestFee: sdk.formatAmount(highestFee, NATIVE_DECIMALS),
        symbol: network.symbol,
        data: transaction.data,
      },
      payment: null,
      // Without a trial, an empty list would sound as if nothing could happen.
      changes:
        !isTried && isEmpty
          ? null
          : changes.map((change) => viewChange(change, named, network.symbol)),
      items: items.map(({ id, amount, collection, isIncoming }) => ({
        isIncoming,
        collection,
        name: collections.get(collection) ?? '',
        id: id.toString(),
        amount: amount.toString(),
      })),
      grants: grants.map((grant) => viewGrant(grant, named, collections)),
      cautions: tidy(cautions),
    },
  };
}

/** Finds out what somebody could do with a signature. Nothing is sent, but it is worth as much as a transaction. */
export async function examineSignature(
  place: Place,
  data: TypedData,
  account: Address,
): Promise<Findings> {
  const payment = sdk.readSignedPayment(data);
  return payment ? examinePayment(place, payment, account) : examinePermit(place, data);
}

/** The recipient can be an app or a person, like with every other payment. */
async function examinePayment(
  place: Place,
  { token, from, to, amount, after, before, isForRecipient }: sdk.SignedPayment,
  account: Address,
): Promise<Findings> {
  const { ask, network, tokens, people } = place;
  const named = await nameTokens(place, [token]);
  const listed = tokens.map(({ address }) => address);
  const cautions: SiteCaution[] = [
    // The token would refuse it, so whoever asks for that wants something else.
    ...(from === account ? [] : [{ kind: 'other-account', isDangerous: true } as const]),
    ...sdk.compareRecipient(to, { people, tokens: [...listed, token] }),
    ...(await sdk.inspectRecipient(ask, to)),
    ...[...named.values()].flatMap((one) => aboutToken(one, network)),
  ];
  return {
    transaction: null,
    payment: { recipient: to, after: toTime(after), before: toTime(before), isForRecipient },
    changes: amount === 0n ? [] : [viewChange({ token, amount: -amount }, named, network.symbol)],
    items: [],
    grants: [],
    cautions: tidy(cautions),
  };
}

/** Milliseconds since 1970, or `null` if that is not a time that anybody will see. */
function toTime(seconds: bigint): number | null {
  const time = Number(seconds) * 1000;
  return seconds > 0n && time < LAST_DAY ? time : null;
}
const LAST_DAY = Date.UTC(2200, 0);

async function examinePermit(place: Place, data: TypedData): Promise<Findings> {
  const all = sdk.readPermit(data) ?? [];
  // A permission for nothing takes an earlier one back.
  const grants = all.filter((grant) => grant.kind !== 'token' || grant.amount > 0n);
  const named = await nameTokens(
    place,
    grants.map(({ token }) => token),
  );
  const collections = await nameCollections(place, collectionsIn(grants));
  const cautions = [
    ...(await aboutGrants(place.ask, grants, named)),
    ...[...named.values()].flatMap((token) => aboutToken(token, place.network)),
  ];
  return {
    transaction: null,
    payment: null,
    changes: [],
    items: [],
    grants: grants.map((grant) => viewGrant(grant, named, collections)),
    cautions: tidy(cautions),
  };
}

/** Asking about more would take too long, and nobody could read it anyway. */
const MOST = 10;

/** Looks up the tokens that are not in the user's list. One that does not say what it is stays without a name. */
async function nameTokens(
  { ask, tokens }: Place,
  addresses: readonly (Address | null)[],
): Promise<Map<Address, sdk.TokenView>> {
  const wanted = [...new Set(addresses)].filter((address) => address !== null).slice(0, MOST);
  const found = await Promise.all(
    wanted.map(async (address) => {
      const listed = tokens.find((token) => token.address === address);
      return listed ?? sdk.lookUpToken(ask, address).then(sdk.asUnverified, () => undefined);
    }),
  );
  return new Map(found.flatMap((token) => (token ? [[token.address, token]] : [])));
}

const collectionsIn = (grants: readonly sdk.Grant[]) =>
  grants.flatMap(({ kind, token }) => (kind === 'token' ? [] : [token]));

/** What the collections call themselves. Nothing depends on it, so a problem there costs only the names. */
async function nameCollections(
  { ask }: Place,
  contracts: readonly Address[],
): Promise<Map<Address, string>> {
  const wanted = [...new Set(contracts)].slice(0, MOST);
  const names = await sdk.nameCollections(ask, wanted).catch(() => new Map<Address, string>());
  return new Map([...names].map(([contract, name]) => [contract, sdk.hideWebAddresses(name)]));
}

async function aboutGrants(
  ask: sdk.Ask,
  grants: readonly sdk.Grant[],
  named: ReadonlyMap<Address, sdk.TokenView>,
): Promise<SiteCaution[]> {
  const spenders = [...new Set(grants.map(({ spender }) => spender))].slice(0, MOST);
  const areApps = await Promise.all(spenders.map((spender) => sdk.isContract(ask, spender)));
  const cautions = grants.flatMap((grant): SiteCaution[] => {
    if (grant.kind === 'all') return [{ kind: 'whole-collection', isDangerous: true }];
    if (grant.kind === 'item' || !sdk.isUnlimited(grant.amount)) return [];
    const symbol = named.get(grant.token)?.symbol ?? null;
    return [{ kind: 'unlimited', isDangerous: true, symbol }];
  });
  // Apps are programs. Somebody with a key who wants to spend the user's tokens is most likely a thief.
  return areApps.includes(false) ? [...cautions, { kind: 'person', isDangerous: true }] : cautions;
}

/** Each only once, and the dangerous ones first. */
function tidy(cautions: readonly SiteCaution[]): SiteCaution[] {
  const once = new Map(cautions.map((caution) => [JSON.stringify(caution), caution]));
  return [...once.values()].sort(
    (one, other) => Number(other.isDangerous) - Number(one.isDangerous),
  );
}

function viewChange(
  { token: address, amount }: sdk.Change,
  named: ReadonlyMap<Address, sdk.TokenView>,
  currency: string,
): ChangeView {
  const isIncoming = amount > 0n;
  const size = isIncoming ? amount : -amount;
  if (address === null) {
    const formatted = sdk.formatAmount(size, NATIVE_DECIMALS);
    return { isIncoming, amount: formatted, symbol: currency, token: null, address };
  }
  const token = named.get(address) ?? null;
  return {
    isIncoming,
    amount: token && sdk.formatAmount(size, token.decimals),
    symbol: token?.symbol ?? '',
    token,
    address,
  };
}

function viewGrant(
  grant: sdk.Grant,
  named: ReadonlyMap<Address, sdk.TokenView>,
  collections: ReadonlyMap<Address, string>,
): GrantView {
  const { spender, token: address } = grant;
  const token = named.get(address) ?? null;
  const limit =
    grant.kind === 'item'
      ? { item: grant.id.toString() }
      : grant.kind === 'all' || sdk.isUnlimited(grant.amount)
        ? null
        : { amount: sdk.formatAmount(grant.amount, token?.decimals ?? 0) };
  const collection = grant.kind === 'token' ? '' : (collections.get(address) ?? '');
  return { spender, address, token, collection, limit };
}
