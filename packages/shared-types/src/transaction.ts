/** Bytes written as hexadecimal, starting with 0x. */
export type Hex = `0x${string}`;

/** A 20-byte Ethereum address, starting with 0x. */
export type Address = `0x${string}`;

interface TransactionFields {
  /** The network this is for. Its signature is worthless on any other chain ID. */
  readonly chainId: number;
  readonly from: Address;
  /** `null` creates a contract. It is written out, so a missing recipient is never taken for one. */
  readonly to: Address | null;
  readonly nonce: number;
  readonly gas: bigint;
  readonly value: bigint;
  readonly data: Hex;
}

/** The usual kind, with EIP-1559 fees. */
export interface FeeMarketTransaction extends TransactionFields {
  readonly type: 'eip1559';
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
}

/** For networks that do not support EIP-1559. */
export interface LegacyTransaction extends TransactionFields {
  readonly type: 'legacy';
  readonly gasPrice: bigint;
}

/** A complete transaction, ready to show and to sign. No field is optional, so nothing is guessed. */
export type Transaction = FeeMarketTransaction | LegacyTransaction;
