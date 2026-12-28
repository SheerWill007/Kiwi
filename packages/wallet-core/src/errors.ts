export type WalletErrorCode =
  | 'account-index'
  | 'password-too-short'
  | 'phrase-checksum'
  | 'phrase-length'
  | 'phrase-word'
  | 'private-key'
  | 'transaction'
  | 'typed-data'
  | 'vault-damaged'
  | 'vault-unreadable'
  | 'vault-version'
  | 'wiped'
  | 'wrong-chain'
  | 'wrong-password'
  | 'wrong-sender';

/**
 * Every expected failure in wallet-core. The message can be shown and logged: it never repeats what the
 * user typed. Errors from libraries are replaced and not kept as the cause, because some of them do. The
 * BIP-39 library, for one, puts the misspelled word of a recovery phrase in its message.
 */
export class WalletError extends Error {
  override readonly name = 'WalletError';
  readonly code: WalletErrorCode;

  constructor(code: WalletErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
