import type { Address } from '@kiwi-wallet/shared-types';
import { getAddress, isAddress } from 'viem';

import { readObject } from './read.ts';
import { checkServicesAddress, type ServicesSession } from './services.ts';

/** Which optional server the user has chosen, and what opens the door there. Part of the encrypted wallet. */
export interface ServicesSettings {
  /** `null` as long as nobody has chosen one. Then Kiwi asks no such server at all. */
  readonly server: string | null;
  /** The accounts that are connected. Each one has signed in by itself. */
  readonly sessions: Readonly<Record<Address, ServicesSession>>;
}

export const DEFAULT_SERVICES: ServicesSettings = { server: null, sessions: {} };

/** Reads settings that were stored earlier. */
export function readServicesSettings(value: unknown): ServicesSettings {
  const { server, sessions } = readObject(value);
  if (server === null) return DEFAULT_SERVICES;
  if (typeof server !== 'string') throw new TypeError('These settings cannot be read.');
  const read: Record<Address, ServicesSession> = {};
  for (const [address, session] of Object.entries(readObject(sessions))) {
    const { token, expiresAt } = readObject(session);
    if (!isAddress(address) || typeof token !== 'string' || !Number.isSafeInteger(expiresAt))
      continue;
    read[getAddress(address)] = { token, expiresAt: expiresAt as number };
  }
  return { server: checkServicesAddress(server), sessions: read };
}
