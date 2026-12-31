export type WalletConnectErrorCode =
  /** This is no link of WalletConnect, or a part of it is missing. */
  | 'app-link'
  /** The link is too old. */
  | 'app-link-old'
  /** WalletConnect's server cannot be reached, or refuses this version of Kiwi. The browser does not say which. */
  | 'app-relay';

/** Something about WalletConnect that did not work. The message is written for the user. */
export class WalletConnectError extends Error {
  override readonly name = 'WalletConnectError';
  readonly code: WalletConnectErrorCode;

  constructor(code: WalletConnectErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
