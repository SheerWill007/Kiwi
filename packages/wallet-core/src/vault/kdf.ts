import { argon2id } from '@noble/hashes/argon2.js';

import { type Bytes, randomBytes, wipe } from '../bytes.ts';

/** How a password is turned into a key. Stored with the vault, so that later vaults can use more. */
export interface KdfSettings {
  readonly memoryKiB: number;
  readonly passes: number;
  readonly parallelism: number;
  readonly salt: Bytes;
}

export const SALT_LENGTH = 16;

/** What every new vault uses. An old vault keeps its own settings until its password is changed. */
const CURRENT = { memoryKiB: 64 * 1024, passes: 3, parallelism: 1 };

/**
 * What a vault may ask for. Less would make a stolen vault easier to guess. More could freeze the
 * browser, so a tampered vault or backup could keep the user out.
 */
const LIMITS = {
  memoryKiB: [64 * 1024, 256 * 1024],
  passes: [3, 10],
  parallelism: [1, 4],
} as const;

export function newKdfSettings(): KdfSettings {
  return { ...CURRENT, salt: randomBytes(SALT_LENGTH) };
}

export function isWithinLimits(settings: Omit<KdfSettings, 'salt'>): boolean {
  return (['memoryKiB', 'passes', 'parallelism'] as const).every((name) => {
    const [low, high] = LIMITS[name];
    return Number.isInteger(settings[name]) && settings[name] >= low && settings[name] <= high;
  });
}

/** Argon2id (RFC 9106). Slow on purpose: about a second, for the user and for anyone guessing. */
export function deriveWrappingKey(password: string, settings: KdfSettings): Bytes {
  const bytes = new TextEncoder().encode(normalizePassword(password));
  try {
    return argon2id(bytes, settings.salt, {
      version: 0x13,
      m: settings.memoryKiB,
      t: settings.passes,
      p: settings.parallelism,
      dkLen: 32,
    });
  } finally {
    wipe(bytes);
  }
}

/** Keyboards can produce the same letter as different characters, such as é. This makes them equal. */
export function normalizePassword(password: string): string {
  return password.normalize('NFKC');
}
