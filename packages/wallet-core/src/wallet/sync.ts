import { type Bytes, wipe } from '../bytes.ts';
import { WalletError } from '../errors.ts';
import { Signer } from '../signer.ts';
import { decrypt, encrypt, IV_LENGTH, KEY_LENGTH, TAG_LENGTH } from '../vault/cipher.ts';
import { fromText, toText } from './contents.ts';

// Two devices with the same recovery phrase can exchange names and settings through a server that cannot read them.
// Both keys for that come from the phrase, so nothing has to be typed on the second device. They are derived in another
// way than accounts, and none of them is ever a key of an account. docs/decisions/0015 explains why.

/** Signs in for the wallet as a whole. Its address holds no money and appears on no blockchain. */
const IDENTITY = 'kiwi-wallet/sync/identity/1';
/** Encrypts what is exchanged. */
const CONTENTS = 'kiwi-wallet/sync/contents/1';

const unreadable = () =>
  new WalletError('sync-unreadable', 'These settings are damaged, or from another wallet.');

export async function syncSigner(entropy: Bytes): Promise<Signer> {
  const key = await derive(entropy, IDENTITY);
  try {
    return new Signer(key);
  } finally {
    wipe(key);
  }
}

/**
 * Encrypts a text. The version is not secret, but nobody can pass the text off as another version: a server could
 * otherwise bring back old settings as if they were new.
 */
export async function sealSync(entropy: Bytes, text: string, version: number): Promise<string> {
  const key = await derive(entropy, CONTENTS);
  try {
    const plaintext = new TextEncoder().encode(text);
    const { iv, data } = await encrypt(key, plaintext, contextOf(version));
    return toText(iv) + toText(data);
  } finally {
    wipe(key);
  }
}

export async function openSync(entropy: Bytes, sealed: string, version: number): Promise<string> {
  if (!/^(?:[0-9a-f]{2})+$/.test(sealed) || sealed.length < 2 * (IV_LENGTH + TAG_LENGTH)) {
    throw unreadable();
  }
  const bytes = fromText(sealed);
  const key = await derive(entropy, CONTENTS);
  try {
    const [iv, data] = [bytes.slice(0, IV_LENGTH), bytes.slice(IV_LENGTH)];
    const plaintext = await decrypt(key, { iv, data }, contextOf(version));
    if (!plaintext) throw unreadable();
    return new TextDecoder().decode(plaintext);
  } finally {
    wipe(key);
  }
}

const contextOf = (version: number): Bytes =>
  new TextEncoder().encode(JSON.stringify(['kiwi-sync', 1, version]));

/** HKDF with SHA-256. Another purpose gives another key, and no key says anything about the others or the phrase. */
async function derive(entropy: Bytes, purpose: string): Promise<Bytes> {
  const secret = await crypto.subtle.importKey('raw', entropy, 'HKDF', false, ['deriveBits']);
  const info = new TextEncoder().encode(purpose);
  const settings = { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info } as const;
  return new Uint8Array(await crypto.subtle.deriveBits(settings, secret, KEY_LENGTH * 8));
}
