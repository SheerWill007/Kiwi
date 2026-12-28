import { entropyToMnemonic, mnemonicToEntropy, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

import { type Bytes, randomBytes, SecretBytes, wipe } from './bytes.ts';
import { derivePrivateKey } from './derivation.ts';
import { WalletError } from './errors.ts';
import { Signer } from './signer.ts';

/** The phrase lengths that BIP-39 allows, and the number of random bytes behind each. */
const ENTROPY_LENGTHS = new Map([
  [12, 16],
  [15, 20],
  [18, 24],
  [21, 28],
  [24, 32],
]);

/**
 * A BIP-39 recovery phrase in English. It is kept as the random bytes behind the words, because bytes
 * can be overwritten and text cannot. Printing or saving this object shows nothing.
 */
export class RecoveryPhrase {
  readonly #entropy: SecretBytes;

  private constructor(entropy: Uint8Array) {
    this.#entropy = new SecretBytes(entropy);
  }

  /** Makes a new phrase from the platform's secure random generator. */
  static create(wordCount: 12 | 24 = 12): RecoveryPhrase {
    const entropy = randomBytes(wordCount === 24 ? 32 : 16);
    try {
      return new RecoveryPhrase(entropy);
    } finally {
      wipe(entropy);
    }
  }

  /** Reads a phrase the user typed or pasted. Capital letters and extra spaces do not matter. */
  static parse(text: string): RecoveryPhrase {
    const words = text.normalize('NFKD').toLowerCase().trim().split(/\s+/);
    if (!ENTROPY_LENGTHS.has(words.length)) {
      throw new WalletError('phrase-length', 'A recovery phrase has 12, 15, 18, 21 or 24 words.');
    }

    const unknown = words.findIndex((word) => !wordlist.includes(word));
    if (unknown !== -1) {
      const position = String(unknown + 1);
      throw new WalletError('phrase-word', `Word ${position} is not a recovery phrase word.`);
    }

    let entropy: Bytes;
    try {
      entropy = mnemonicToEntropy(words.join(' '), wordlist);
    } catch {
      throw new WalletError('phrase-checksum', 'One of the words is wrong, or two are swapped.');
    }
    try {
      return new RecoveryPhrase(entropy);
    } finally {
      wipe(entropy);
    }
  }

  /** Reads a phrase back from the bytes that `entropy` returned. */
  static fromEntropy(entropy: Uint8Array): RecoveryPhrase {
    if (![...ENTROPY_LENGTHS.values()].includes(entropy.length)) {
      throw new WalletError('phrase-length', 'This is not a stored recovery phrase.');
    }
    return new RecoveryPhrase(entropy);
  }

  /** The words, to show to the user. Text stays in memory until the engine clears it. */
  words(): string[] {
    return entropyToMnemonic(this.#entropy.read(), wordlist).split(' ');
  }

  /** The secret behind the words, to store in a vault. This is a copy, so wipe it after use. */
  entropy(): Bytes {
    return this.#entropy.read().slice();
  }

  /** The signer for the account at a path, such as `accountPath(0)`. */
  signer(path: readonly number[]): Signer {
    const key = this.privateKey(path);
    try {
      return new Signer(key);
    } finally {
      wipe(key);
    }
  }

  /** The private key at a path. Wipe it after use. */
  privateKey(path: readonly number[]): Bytes {
    const seed = mnemonicToSeedSync(this.words().join(' '));
    try {
      return derivePrivateKey(seed, path);
    } finally {
      wipe(seed);
    }
  }

  wipe(): void {
    this.#entropy.wipe();
  }
}
