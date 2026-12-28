import type { Address } from '@kiwi-wallet/shared-types';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { isAddress } from 'viem';

import type { Bytes } from '../bytes.ts';
import { WalletError } from '../errors.ts';

/** How an account gets its key. */
export type AccountOrigin =
  | { readonly kind: 'phrase'; readonly index: number }
  | { readonly kind: 'kiwi3'; readonly number: number }
  | { readonly kind: 'imported'; readonly privateKey: string };

export type StoredAccount = AccountOrigin & {
  readonly name: string;
  /** Kept so that the list opens quickly. Checked against the key on every unlock. */
  readonly address: Address;
};

/** Everything the vault holds. docs/vault-format.md describes it, so that others can read a backup. */
export interface Contents {
  /** The random bytes behind the recovery phrase. Absent if the wallet only has imported keys. */
  readonly entropy: string | null;
  /** Whether the user proved that they wrote the phrase down. */
  readonly backedUp: boolean;
  readonly autoLockMinutes: AutoLockMinutes;
  readonly selected: Address;
  readonly accounts: readonly StoredAccount[];
  readonly settings: Settings;
}

/**
 * What the rest of Kiwi keeps in the wallet, such as networks and the user's own servers. wallet-core stores it
 * and does not look inside.
 */
export type Settings = Readonly<Record<string, unknown>>;

export const AUTO_LOCK_MINUTES = [5, 15, 30, 60] as const;
export type AutoLockMinutes = (typeof AUTO_LOCK_MINUTES)[number];

/** Version 1 had no settings. */
const VERSION = 2;
const HEX = /^(?:[0-9a-f]{2})+$/;

const damaged = () => new WalletError('vault-damaged', 'This vault is damaged or was changed.');

export function encodeContents(contents: Contents): Bytes {
  return new TextEncoder().encode(JSON.stringify({ version: VERSION, ...contents }));
}

/**
 * Reads the contents of a vault. Only someone with the password can have written them, so this looks for
 * mistakes and for contents from a newer Kiwi, not for attacks.
 */
export function decodeContents(bytes: Bytes): Contents {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw damaged();
  }
  const { version, entropy, backedUp, autoLockMinutes, selected, accounts, ...rest } =
    asObject(value);
  if (version !== 1 && version !== VERSION) {
    throw new WalletError('vault-version', 'This vault needs a newer version of Kiwi.');
  }

  const isValid =
    (entropy === null || (typeof entropy === 'string' && HEX.test(entropy))) &&
    typeof backedUp === 'boolean' &&
    isAutoLock(autoLockMinutes) &&
    Array.isArray(accounts) &&
    accounts.length > 0;
  if (!isValid) throw damaged();

  const stored = accounts.map(readAccount);
  const active = stored.find(({ address }) => address === selected);
  const needsPhrase = stored.some(({ kind }) => kind !== 'imported');
  if (!active || (needsPhrase && entropy === null)) throw damaged();
  const settings = version === 1 ? {} : asObject(rest['settings']);
  return {
    entropy,
    backedUp,
    autoLockMinutes,
    selected: active.address,
    accounts: stored,
    settings,
  };
}

export const isAutoLock = (value: unknown): value is AutoLockMinutes =>
  AUTO_LOCK_MINUTES.some((minutes) => minutes === value);

function readAccount(value: unknown): StoredAccount {
  const { name, address, kind, index, number, privateKey } = asObject(value);
  if (typeof name !== 'string' || typeof address !== 'string' || !isAddress(address)) {
    throw damaged();
  }
  if (kind === 'phrase' && typeof index === 'number') return { name, address, kind, index };
  if (kind === 'kiwi3' && typeof number === 'number') return { name, address, kind, number };
  if (kind === 'imported' && typeof privateKey === 'string' && HEX.test(privateKey)) {
    return { name, address, kind, privateKey };
  }
  throw damaged();
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw damaged();
  return value as Record<string, unknown>;
}

export const toText = (secret: Uint8Array): string => bytesToHex(secret);
export const fromText = (secret: string): Bytes => hexToBytes(secret);
