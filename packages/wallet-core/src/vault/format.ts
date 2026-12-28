import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

import type { Bytes } from '../bytes.ts';
import { WalletError } from '../errors.ts';
import { IV_LENGTH, KEY_LENGTH, type Sealed, TAG_LENGTH } from './cipher.ts';
import { isWithinLimits, type KdfSettings, SALT_LENGTH } from './kdf.ts';

/** The parts of a vault. docs/vault-format.md describes the text form. */
export interface VaultParts {
  readonly kdf: KdfSettings;
  /** The data key, encrypted with the key from the password. */
  readonly key: Sealed;
  /** What the vault holds, encrypted with the data key. */
  readonly contents: Sealed;
}

const FORMAT = 'kiwi-vault';
const VERSION = 1;
const KDF = 'argon2id';

/** Far more than any wallet needs, and small enough to read safely. */
const MAX_TEXT_LENGTH = 4 * 1024 * 1024;

const damaged = () => new WalletError('vault-damaged', 'This vault is damaged or was changed.');

/**
 * Binds a ciphertext to its job and to every setting of its vault. Changing the version or a setting,
 * or swapping the two ciphertexts, then makes decryption fail.
 */
export function contextFor(job: 'key' | 'contents', kdf: KdfSettings): Bytes {
  const { memoryKiB, passes, parallelism, salt } = kdf;
  const settings = [FORMAT, VERSION, job, KDF, memoryKiB, passes, parallelism, bytesToHex(salt)];
  return new TextEncoder().encode(JSON.stringify(settings));
}

export function encodeVault({ kdf, key, contents }: VaultParts): string {
  const { memoryKiB, passes, parallelism, salt } = kdf;
  const text = JSON.stringify({
    format: FORMAT,
    version: VERSION,
    kdf: { name: KDF, memoryKiB, passes, parallelism, salt: bytesToHex(salt) },
    key: { iv: bytesToHex(key.iv), data: bytesToHex(key.data) },
    contents: { iv: bytesToHex(contents.iv), data: bytesToHex(contents.data) },
  });
  // Never write what `decodeVault` would refuse to read. That would lock the user out.
  if (text.length > MAX_TEXT_LENGTH) throw new RangeError('This is too much for one vault.');
  return text;
}

/** Reads a vault from storage or from a backup file. Both can be damaged, or made to do harm. */
export function decodeVault(text: string): VaultParts {
  const vault = parseJson(text);
  if (vault['format'] !== FORMAT) {
    throw new WalletError('vault-unreadable', 'This is not a Kiwi vault.');
  }
  if (vault['version'] !== VERSION) {
    throw new WalletError('vault-version', 'This vault needs a newer version of Kiwi.');
  }
  requireExactly(vault, ['format', 'version', 'kdf', 'key', 'contents']);
  return {
    kdf: readKdf(vault['kdf']),
    key: readSealed(vault['key'], KEY_LENGTH + TAG_LENGTH),
    contents: readSealed(vault['contents']),
  };
}

function parseJson(text: string): Record<string, unknown> {
  try {
    const value: unknown = text.length <= MAX_TEXT_LENGTH ? JSON.parse(text) : undefined;
    if (isObject(value)) return value;
  } catch {
    // Not JSON. Falls through to the same error.
  }
  throw new WalletError('vault-unreadable', 'This is not a Kiwi vault.');
}

function readKdf(value: unknown): KdfSettings {
  const kdf = requireExactly(value, ['name', 'memoryKiB', 'passes', 'parallelism', 'salt']);
  const numbers = {
    memoryKiB: Number(kdf['memoryKiB']),
    passes: Number(kdf['passes']),
    parallelism: Number(kdf['parallelism']),
  };
  const areNumbers = Object.keys(numbers).every((name) => typeof kdf[name] === 'number');
  if (kdf['name'] !== KDF || !areNumbers || !isWithinLimits(numbers)) throw damaged();
  return { ...numbers, salt: readHex(kdf['salt'], SALT_LENGTH) };
}

function readSealed(value: unknown, length?: number): Sealed {
  const sealed = requireExactly(value, ['iv', 'data']);
  const data = readHex(sealed['data'], length);
  if (data.length < TAG_LENGTH) throw damaged();
  return { iv: readHex(sealed['iv'], IV_LENGTH), data };
}

function readHex(value: unknown, length?: number): Bytes {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{2})*$/.test(value)) throw damaged();
  const bytes = hexToBytes(value);
  if (length !== undefined && bytes.length !== length) throw damaged();
  return bytes;
}

/** Nothing may be missing, and nothing unknown is skipped in silence. */
function requireExactly(value: unknown, names: readonly string[]): Record<string, unknown> {
  if (!isObject(value)) throw damaged();
  const keys = Object.keys(value);
  if (keys.length !== names.length || !names.every((name) => keys.includes(name))) throw damaged();
  return value;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
