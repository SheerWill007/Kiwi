import * as sdk from '@kiwi-wallet/blockchain-sdk';
import type { Address } from '@kiwi-wallet/shared-types';
import type { TypedData } from '@kiwi-wallet/wallet-core';

import type { ChangeView, GrantView, SiteCaution, SiteReview } from '../protocol.ts';
import { aboutFee, aboutToken, NATIVE_DECIMALS } from './cautions.ts';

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
): Promise<{ priced: sdk.Priced; token: sdk.TokenView | null; findings: Findings }> {
  const { ask, network, tokens, people } = place;
  const listed = tokens.map(({ address }) => address);
  const priced = await sdk.prepareCall(ask, network, call, nextNonce);
  const { transaction, fee, highestFee } = priced;
  const effects = await sdk.findEffects(ask, transaction, listed);

  const { kind, recipient, token } = sdk.describeTransaction(transaction);
  const meaning = sdk.meaningOf(transaction);
  const grants = effects?.grants ?? sdk.grantsOf(transaction);
  const changes = effects?.changes ?? null;
  const named = await nameTokens(place, [
    token,
    ...[...(changes ?? []), ...grants].map((one) => one.token),
  ]);

  const isMystery = effects === null && (meaning.kind === 'call' || meaning.kind === 'create');
  // A contract can have permissions of its own kind, and then nothing here shows them.
  const isSilent =
    meaning.kind === 'call' &&
    changes?.length === 0 &&
    effects?.items.length === 0 &&
    grants.length === 0;
  const cautions: SiteCaution[] = [
    ...(isMystery ? [{ kind: 'untried', isDangerous: true } as const] : []),
    ...(isSilent ? [{ kind: 'no-change', isDangerous: false } as const] : []),
    ...(await aboutGrants(ask, grants, named)),
    ...(meaning.kind === 'transfer'
      ? [
          ...sdk.compareRecipient(meaning.recipient, { people, tokens: listed }),
          ...(await sdk.inspectRecipient(ask, meaning.recipient)),
        ]
      : []),
    ...[...named.values()].flatMap((one) => aboutToken(one, network)),
    ...aboutFee(priced, network),
  ];
  return {
    priced,
    token: token && (named.get(token) ?? null),
    findings: {
      transaction: {
        kind,
        recipient,
        fee: sdk.formatAmount(fee, NATIVE_DECIMALS),
        highestFee: sdk.formatAmount(highestFee, NATIVE_DECIMALS),
        symbol: network.symbol,
        data: transaction.data,
      },
      changes: changes?.map((change) => viewChange(change, named, network.symbol)) ?? null,
      items: (effects?.items ?? []).map(({ id, ...item }) => ({ ...item, id: id.toString() })),
      grants: grants.map((grant) => viewGrant(grant, named)),
      cautions: tidy(cautions),
    },
  };
}

/** Finds out who could spend what with a signature. Nothing is sent, but it is worth as much as a transaction. */
export async function examinePermit(place: Place, data: TypedData): Promise<Findings> {
  const all = sdk.readPermit(data) ?? [];
  // A permission for nothing takes an earlier one back.
  const grants = all.filter((grant) => grant.kind !== 'token' || grant.amount > 0n);
  const named = await nameTokens(
    place,
    grants.map(({ token }) => token),
  );
  const cautions = [
    ...(await aboutGrants(place.ask, grants, named)),
    ...[...named.values()].flatMap((token) => aboutToken(token, place.network)),
  ];
  return {
    transaction: null,
    changes: [],
    items: [],
    grants: grants.map((grant) => viewGrant(grant, named)),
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

function viewGrant(grant: sdk.Grant, named: ReadonlyMap<Address, sdk.TokenView>): GrantView {
  const { spender, token: address } = grant;
  const token = named.get(address) ?? null;
  const limit =
    grant.kind === 'item'
      ? { item: grant.id.toString() }
      : grant.kind === 'all' || sdk.isUnlimited(grant.amount)
        ? null
        : { amount: sdk.formatAmount(grant.amount, token?.decimals ?? 0) };
  return { spender, address, token, limit };
}
