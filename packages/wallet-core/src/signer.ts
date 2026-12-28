import type { Address, Hex, Transaction } from '@kiwi-wallet/shared-types';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { getAddress, hashMessage } from 'viem';

import { type Bytes, SecretBytes, toHex } from './bytes.ts';
import { WalletError } from './errors.ts';
import { encodeTransaction, parseTransaction, type Signature } from './transaction.ts';
import { hashStrictTypedData, type TypedData } from './typed-data.ts';

export interface SignedTransaction {
  /** What to broadcast. */
  readonly raw: Hex;
  /** Our own hash of it, to compare with the one an RPC node returns. */
  readonly hash: Hex;
}

/** Reads a private key the user typed or pasted: 64 hexadecimal digits, with or without 0x. */
export function parsePrivateKey(text: string): Bytes {
  const digits = text.trim().replace(/^0x/i, '');
  const key = /^[0-9a-f]{64}$/i.test(digits) ? hexToBytes(digits) : undefined;
  if (!key || !secp256k1.utils.isValidSecretKey(key)) {
    throw new WalletError('private-key', 'This is not a private key.');
  }
  return key;
}

/**
 * Signs for one account. The private key goes in and never comes out: it is in a private field, so
 * printing or saving this object shows only the address.
 *
 * There is deliberately no way to sign a bare hash. A hash can hide a transaction, so everything
 * signed here is read first, and marked as a message, typed data or a transaction.
 */
export class Signer {
  readonly address: Address;
  readonly #key: SecretBytes;

  /** Keeps its own copy of the key, so the caller can wipe theirs. */
  constructor(privateKey: Uint8Array) {
    if (!secp256k1.utils.isValidSecretKey(privateKey)) {
      throw new WalletError('private-key', 'This is not a private key.');
    }
    const publicKey = secp256k1.getPublicKey(privateKey, false);
    this.address = getAddress(toHex(keccak_256(publicKey.subarray(1)).subarray(12)));
    this.#key = new SecretBytes(privateKey);
  }

  /** Signs a message like `personal_sign`: with the standard prefix, so it cannot be a transaction. */
  signMessage(message: Uint8Array): Hex {
    return joinSignature(this.#sign(hashMessage({ raw: message }, 'bytes')));
  }

  /** Signs EIP-712 typed data. If it names a chain ID, that must be `chainId`, the active network. */
  signTypedData(data: TypedData, chainId: number): Hex {
    return joinSignature(this.#sign(hashStrictTypedData(data, chainId)));
  }

  /** Signs a transaction that is from this account and for `chainId`, the active network. */
  signTransaction(transaction: Transaction, chainId: number): SignedTransaction {
    const checked = parseTransaction(transaction);
    if (checked.chainId !== chainId) {
      throw new WalletError('wrong-chain', 'This transaction is for another network.');
    }
    if (checked.from !== this.address) {
      throw new WalletError('wrong-sender', 'This transaction is from another account.');
    }
    const signature = this.#sign(keccak_256(encodeTransaction(checked)));
    const raw = encodeTransaction(checked, signature);
    return { raw: toHex(raw), hash: toHex(keccak_256(raw)) };
  }

  wipe(): void {
    this.#key.wipe();
  }

  #sign(digest: Uint8Array): Signature {
    // `prehash` would hash the digest again, with SHA-256.
    const bytes = secp256k1.sign(digest, this.#key.read(), { prehash: false, format: 'recovered' });
    const [yParity] = bytes;
    // Ethereum has no room for the other two values. They come up about once in 2^127 signatures.
    if (yParity !== 0 && yParity !== 1) throw new Error('This signature cannot be used.');
    return { yParity, r: toHex(bytes.subarray(1, 33)), s: toHex(bytes.subarray(33)) };
  }
}

/** The 65 bytes that dApps and contracts expect: r, s, then 27 or 28. */
function joinSignature({ r, s, yParity }: Signature): Hex {
  return `${r}${s.slice(2)}${yParity === 0 ? '1b' : '1c'}`;
}
