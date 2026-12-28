import type { Hex } from '@kiwi-wallet/shared-types';
import { bytesToHex } from '@noble/hashes/utils.js';

import { WalletError } from './errors.ts';

export type Bytes = Uint8Array<ArrayBuffer>;

/** Fresh random bytes from the platform's secure generator, the only source wallet-core uses. */
export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length));
}

export function toHex(bytes: Uint8Array): Hex {
  return `0x${bytesToHex(bytes)}`;
}

/**
 * Overwrites secret bytes once they are no longer needed. That shortens how long a secret stays in
 * memory, but JavaScript cannot promise that no copy is left.
 */
export function wipe(...secrets: Uint8Array[]): void {
  for (const secret of secrets) secret.fill(0);
}

/**
 * Its own copy of some secret bytes. After `wipe`, reading fails instead of returning zeros. Zeros
 * would be dangerous: as a recovery phrase they are valid, and everyone knows that phrase.
 */
export class SecretBytes {
  #bytes: Bytes | undefined;

  constructor(bytes: Uint8Array) {
    this.#bytes = Uint8Array.from(bytes);
  }

  read(): Bytes {
    if (!this.#bytes)
      throw new WalletError('wiped', 'This secret was already removed from memory.');
    return this.#bytes;
  }

  wipe(): void {
    if (this.#bytes) wipe(this.#bytes);
    this.#bytes = undefined;
  }
}
