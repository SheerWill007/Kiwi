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
/** Each kind of text that is exchanged has a key of its own. */
const CONTENTS = 'kiwi-wallet/sync/contents/1';
const CONNECTIONS = 'kiwi-wallet/sync/connections/1';

/**
 * What a text is, and where it belongs. This is not secret, but nobody can pass the text off as anything else: a server
 * could otherwise bring back old settings as if they were new, or mix up two devices.
 */
export type SyncPlace =
  /** Names and settings, which all devices have in common. */
  | { readonly kind: 'settings'; readonly version: number }
  /** What one device is connected with. */
  | { readonly kind: 'connections'; readonly device: string; readonly version: number };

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

export async function sealSync(entropy: Bytes, text: string, place: SyncPlace): Promise<string> {
  const { purpose, context } = describe(place);
  const key = await derive(entropy, purpose);
  try {
    const plaintext = new TextEncoder().encode(text);
    const { iv, data } = await encrypt(key, plaintext, context);
    return toText(iv) + toText(data);
  } finally {
    wipe(key);
  }
}

export async function openSync(entropy: Bytes, sealed: string, place: SyncPlace): Promise<string> {
  if (!/^(?:[0-9a-f]{2})+$/.test(sealed) || sealed.length < 2 * (IV_LENGTH + TAG_LENGTH)) {
    throw unreadable();
  }
  const bytes = fromText(sealed);
  const { purpose, context } = describe(place);
  const key = await derive(entropy, purpose);
  try {
    const [iv, data] = [bytes.slice(0, IV_LENGTH), bytes.slice(IV_LENGTH)];
    const plaintext = await decrypt(key, { iv, data }, context);
    if (!plaintext) throw unreadable();
    return new TextDecoder().decode(plaintext);
  } finally {
    wipe(key);
  }
}

function describe(place: SyncPlace): { purpose: string; context: Bytes } {
  const [purpose, ...words] =
    place.kind === 'settings'
      ? [CONTENTS, 'kiwi-sync', 1, place.version]
      : [CONNECTIONS, 'kiwi-connections', 1, place.device, place.version];
  return { purpose, context: new TextEncoder().encode(JSON.stringify(words)) };
}

/** HKDF with SHA-256. Another purpose gives another key, and no key says anything about the others or the phrase. */
async function derive(entropy: Bytes, purpose: string): Promise<Bytes> {
  const secret = await crypto.subtle.importKey('raw', entropy, 'HKDF', false, ['deriveBits']);
  const info = new TextEncoder().encode(purpose);
  const settings = { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info } as const;
  return new Uint8Array(await crypto.subtle.deriveBits(settings, secret, KEY_LENGTH * 8));
}
