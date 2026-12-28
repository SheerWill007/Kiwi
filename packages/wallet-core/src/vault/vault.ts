import { type Bytes, randomBytes, wipe } from '../bytes.ts';
import { WalletError } from '../errors.ts';
import { decrypt, encrypt, KEY_LENGTH } from './cipher.ts';
import { contextFor, decodeVault, encodeVault } from './format.ts';
import { deriveWrappingKey, newKdfSettings, normalizePassword } from './kdf.ts';

/** Applies to new passwords only. An older backup keeps opening with the one it has. */
export const MIN_PASSWORD_LENGTH = 12;

export interface OpenVault {
  /** Encrypted text. The same text is stored on the device and saved as a backup file. */
  readonly vault: string;
  /** Opens the vault without the password. Keep it in memory only, and wipe it to lock the wallet. */
  readonly dataKey: Bytes;
}

/** Encrypts `contents` under a new random data key, and that key under the password. */
export async function createVault(password: string, contents: Bytes): Promise<OpenVault> {
  if (Array.from(normalizePassword(password)).length < MIN_PASSWORD_LENGTH) {
    const least = String(MIN_PASSWORD_LENGTH);
    throw new WalletError('password-too-short', `Use at least ${least} characters.`);
  }
  const kdf = newKdfSettings();
  const dataKey = randomBytes(KEY_LENGTH);
  const wrappingKey = deriveWrappingKey(password, kdf);
  try {
    const key = await encrypt(wrappingKey, dataKey, contextFor('key', kdf));
    const sealed = await encrypt(dataKey, contents, contextFor('contents', kdf));
    return { vault: encodeVault({ kdf, key, contents: sealed }), dataKey };
  } finally {
    wipe(wrappingKey);
  }
}

/** Checks the password and returns the data key. Asking for the password again also goes through here. */
export async function unlockVault(vault: string, password: string): Promise<Bytes> {
  const { kdf, key } = decodeVault(vault);
  const wrappingKey = deriveWrappingKey(password, kdf);
  try {
    const dataKey = await decrypt(wrappingKey, key, contextFor('key', kdf));
    // A changed vault fails here too. Nothing can tell the two apart.
    if (!dataKey) throw new WalletError('wrong-password', 'Wrong password.');
    return dataKey;
  } finally {
    wipe(wrappingKey);
  }
}

/** Decrypts the contents. Wipe them as soon as they are not needed. */
export async function readVault(vault: string, dataKey: Bytes): Promise<Bytes> {
  const { kdf, contents } = decodeVault(vault);
  const plaintext = await decrypt(dataKey, contents, contextFor('contents', kdf));
  if (!plaintext) throw new WalletError('vault-damaged', 'This vault is damaged or was changed.');
  return plaintext;
}

/** Replaces the contents and keeps the password. */
export async function writeVault(vault: string, dataKey: Bytes, contents: Bytes): Promise<string> {
  // Proves that this key belongs to this vault. A wrong one would make it impossible to open.
  wipe(await readVault(vault, dataKey));
  const { kdf, key } = decodeVault(vault);
  const sealed = await encrypt(dataKey, contents, contextFor('contents', kdf));
  return encodeVault({ kdf, key, contents: sealed });
}

/**
 * Makes a new vault with the same contents. Its data key is new as well, so the old password and an
 * old copy of the vault are no help in opening it. Old backups still open with the old password.
 */
export async function changePassword(
  vault: string,
  currentPassword: string,
  newPassword: string,
): Promise<OpenVault> {
  const dataKey = await unlockVault(vault, currentPassword);
  try {
    const contents = await readVault(vault, dataKey);
    try {
      return await createVault(newPassword, contents);
    } finally {
      wipe(contents);
    }
  } finally {
    wipe(dataKey);
  }
}
