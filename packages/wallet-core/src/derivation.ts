import { HDKey } from '@scure/bip32';

import type { Bytes } from './bytes.ts';
import { WalletError } from './errors.ts';

/** Added to a step in a path to harden it, written with an apostrophe in `m/44'`. */
export const HARDENED = 0x8000_0000;

/** `m/44'/60'/0'/0/index`, the path that Ethereum wallets share. The index starts at 0. */
export function accountPath(index: number): number[] {
  return [HARDENED + 44, HARDENED + 60, HARDENED, 0, checkStep(index)];
}

/**
 * `m/44'/60'/number'/0/0`, the path that Kiwi 3.0 used by mistake. Its numbers start at 1. It made a new
 * phrase for every wallet but kept counting, so the only account of a phrase can have any number.
 */
export function kiwi3Path(number: number): number[] {
  return [HARDENED + 44, HARDENED + 60, HARDENED + checkStep(number, 1), 0, 0];
}

function checkStep(step: number, least = 0): number {
  if (!Number.isInteger(step) || step < least || step >= HARDENED) {
    throw new WalletError('account-index', 'The account number is out of range.');
  }
  return step;
}

/** Follows a BIP-32 path from a seed to a private key, and wipes every key along the way. */
export function derivePrivateKey(seed: Uint8Array, path: readonly number[]): Bytes {
  let node = HDKey.fromMasterSeed(seed);
  try {
    for (const step of path) {
      const child = node.deriveChild(step);
      node.wipePrivateData();
      node = child;
    }
    // A copy, so wiping the node below does not touch it.
    const key = node.privateKey;
    if (!key) throw new Error('A path from a seed always ends in a private key.');
    return key;
  } finally {
    node.wipePrivateData();
  }
}
