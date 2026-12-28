import type { ServicesSession } from '@kiwi-wallet/blockchain-sdk';

/** What the devices of a user exchange, one entry for every single thing. shared.ts describes them. */
export type Items = Readonly<Record<string, unknown>>;

/** What this device and the others had in common when they last met. */
export interface Agreed {
  /** The version that this device has seen last, or 0 before the first time. */
  readonly version: number;
  /** What was in it. */
  readonly base: Items;
  /** What this device cannot use, such as something from a newer Kiwi. It stays there for the others. */
  readonly skipped: readonly string[];
}

/** How this device takes part in the exchange of names and settings. Part of the encrypted wallet. */
export interface SyncSettings extends Agreed {
  readonly session: ServicesSession;
  /** Milliseconds since 1970, or 0 before the first time. */
  readonly syncedAt: number;
}

/** Reads settings that were stored earlier. */
export function readSync(value: unknown): SyncSettings | null {
  if (value === null) return null;
  const { session, version, base, skipped, syncedAt } = value as SyncSettings;
  const isValid =
    typeof session.token === 'string' &&
    [session.expiresAt, version, syncedAt].every(Number.isSafeInteger) &&
    typeof base === 'object' &&
    Array.isArray(skipped);
  if (!isValid) throw new TypeError('These settings cannot be read.');
  return { session, version, base, skipped, syncedAt };
}
