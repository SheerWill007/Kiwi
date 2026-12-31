import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

import { changePart, readPart } from './settings.ts';
import type { Agreed, Items } from './sync-settings.ts';

/*
 * What the devices of a user exchange. Every single thing has its own entry, so two devices can change different
 * things at the same time. There is no key, no phrase and no address of an account in here.
 *
 * - `account 0`: the name of the first account of the recovery phrase. The other device derives the account itself.
 * - `kiwi3 17`: the name of the old Kiwi 3.0 account with this number.
 * - `network 1234`: a network that the user added.
 * - `token 1 0x…`: a token that the user added on the network with chain ID 1.
 * - `hidden 1 0x…`: a token there that the user does not want to see.
 */

const FORMAT = 1;

export const writeItems = (items: Items): string => JSON.stringify({ format: FORMAT, items });

export function readItems(text: string): Items {
  const { format, items } = JSON.parse(text) as { format: unknown; items: unknown };
  if (format !== FORMAT || typeof items !== 'object' || items === null) {
    throw new core.WalletError('sync-unreadable', 'These settings need a newer version of Kiwi.');
  }
  return items as Items;
}

const ACCOUNT_KINDS = { phrase: 'account', kiwi3: 'kiwi3', imported: undefined } as const;

/** The name of an account that means the same on every device. */
export function keyOfAccount({ kind, number }: core.AccountView): string | undefined {
  const name = ACCOUNT_KINDS[kind];
  // An imported key exists on this device only.
  return name === undefined ? undefined : `${name} ${String(number)}`;
}

/** Everything on this device that others may know. */
export function collect(view: core.WalletView): Items {
  const items: Record<string, unknown> = {};
  for (const account of view.accounts) {
    const key = keyOfAccount(account);
    if (key !== undefined) items[key] = account.name;
  }
  for (const { chainId, ...network } of readPart(view, 'networks').added) {
    if (isPublic(network.server)) items[`network ${String(chainId)}`] = network;
  }
  for (const [chainId, { added, hidden }] of Object.entries(readPart(view, 'tokens'))) {
    for (const { address, ...token } of added) items[`token ${chainId} ${address}`] = token;
    for (const address of hidden) items[`hidden ${chainId} ${address}`] = true;
  }
  return items;
}

/** Whether the address of a server is only a host. Anything after it is often a personal key. */
function isPublic(server: string): boolean {
  const { pathname, search } = new URL(server);
  return pathname === '/' && search === '';
}

/** Networks that this device uses with a server that nobody else should know. */
const privateNetworks = (view: core.WalletView): string[] =>
  readPart(view, 'networks')
    .added.filter(({ server }) => !isPublic(server))
    .map(({ chainId }) => `network ${String(chainId)}`);

/**
 * Brings the changes of two devices together. What only one of them changed since they last agreed is taken over.
 * If both changed the same thing, this device wins, because it comes later.
 */
export function merge(
  { version, base, skipped }: Agreed,
  view: core.WalletView,
  theirs: Items,
  theirVersion: number,
): Items {
  const mine = collect(view);
  // A new device takes over what the others have. Its own names are usually still the ones that Kiwi made up.
  if (version === 0) return { ...mine, ...theirs };
  // The server has lost something, or pretends to. Nothing that this device knows may get lost through that.
  if (theirVersion < version) return { ...theirs, ...mine };

  const unknown = new Set([...skipped, ...privateNetworks(view)]);
  const merged: Record<string, unknown> = {};
  for (const key of Object.keys({ ...mine, ...theirs })) {
    const isMine = !unknown.has(key) && !isSameValue(mine[key], base[key]);
    // Accounts are only ever added.
    const isAccount = /^(?:account|kiwi3) /.test(key);
    const value = (isMine ? mine[key] : theirs[key]) ?? (isAccount ? mine[key] : undefined);
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

export function isSame(one: Items, other: Items): boolean {
  return Object.keys({ ...one, ...other }).every((key) => isSameValue(one[key], other[key]));
}

const isSameValue = (one: unknown, other: unknown) => describe(one) === describe(other);

/** The fields of an entry can come in any order. */
const describe = (value: unknown): string | undefined =>
  typeof value === 'object' && value !== null
    ? JSON.stringify(value, Object.keys(value).sort())
    : JSON.stringify(value);

/** Changes this device so that it has everything in the list, as far as it can. */
export async function apply(before: core.OpenWallet, items: Items): Promise<core.OpenWallet> {
  const { selected } = await core.viewWallet(before);
  let wallet = await addAccounts(before, items);
  const names = (await core.viewWallet(wallet)).accounts.flatMap((account) => {
    const name = items[keyOfAccount(account) ?? ''];
    return typeof name === 'string' ? [[account.address, name] as const] : [];
  });
  wallet = await core.takeOverNames(wallet, Object.fromEntries(names));
  wallet = await core.selectAccount(wallet, selected);
  wallet = await changePart(wallet, 'networks', (networks) => withNetworks(networks, items));
  return changePart(wallet, 'tokens', () => tokensIn(items));
}

async function addAccounts(before: core.OpenWallet, items: Items): Promise<core.OpenWallet> {
  let wallet = before;
  const { accounts } = await core.viewWallet(wallet);
  const numbersOf = (kind: core.AccountView['kind']) =>
    accounts.flatMap((account) => (account.kind === kind ? [Number(account.number)] : []));
  const room = core.MAX_ACCOUNTS - accounts.length;

  const last = Math.max(-1, ...entries(items, 'account').map(([number]) => Number(number)));
  const missing = Math.min(last - Math.max(-1, ...numbersOf('phrase')), room);
  for (let count = 0; count < missing; count++) wallet = await core.addAccount(wallet);

  const known = new Set(numbersOf('kiwi3'));
  const old = entries(items, 'kiwi3')
    .map(([number]) => Number(number))
    .filter((number) => !known.has(number))
    .slice(0, Math.max(0, room - Math.max(0, missing)));
  return old.length > 0 ? core.addKiwi3Accounts(wallet, old) : wallet;
}

function withNetworks(before: sdk.NetworkSettings, items: Items): sdk.NetworkSettings {
  const kept = before.added.filter(({ server }) => !isPublic(server));
  const networks = entries(items, 'network').reduce<sdk.NetworkSettings>(
    (settings, [chainId, network]) =>
      ifPossible(settings, () => {
        const wanted = {
          ...(network as Omit<sdk.AddedNetwork, 'chainId'>),
          chainId: Number(chainId),
        };
        const isTaken = sdk
          .listNetworks(settings)
          .some(({ name }) => name.toLowerCase() === wanted.name.toLowerCase());
        const name = isTaken ? `Network ${chainId}` : wanted.name;
        return sdk.addNetwork(settings, { ...wanted, name });
      }),
    { ...before, added: kept },
  );
  // If this one is gone, reading the settings goes back to the usual one.
  return { ...networks, selected: before.selected };
}

function tokensIn(items: Items): sdk.TokenSettings {
  const added = entries(items, 'token').reduce<sdk.TokenSettings>(
    (tokens, [chainId, token, address]) =>
      ifPossible(tokens, () => {
        const read = sdk.readToken({ ...(token as object), address });
        return sdk.addToken(tokens, Number(chainId), read);
      }),
    {},
  );
  return entries(items, 'hidden').reduce<sdk.TokenSettings>(
    (tokens, [chainId, , address]) =>
      ifPossible(tokens, () => sdk.hideToken(tokens, Number(chainId), address, true)),
    added,
  );
}

/** All entries of one kind: the number in their name, what they say, and the address in their name. */
function entries(items: Items, kind: string): [string, unknown, string][] {
  return Object.entries(items).flatMap(([key, value]) => {
    const [found, number = '', address = ''] = key.split(' ');
    return found === kind && /^\d{1,16}$/.test(number) ? [[number, value, address]] : [];
  });
}

/** One entry that does not work here must not stop the others. */
function ifPossible<T>(state: T, change: () => T): T {
  try {
    return change();
  } catch {
    return state;
  }
}
