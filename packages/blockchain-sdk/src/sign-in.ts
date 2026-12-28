import type { Address, ApiSchemas } from '@kiwi-wallet/shared-types';

import { ServerProblem } from './errors.ts';
import { readObject } from './read.ts';

/** What somebody signs in for: the payments of an account, or a place for encrypted names and settings. */
export type Purpose = ApiSchemas['Purpose'];

export type Challenge = ApiSchemas['Challenge'];

const STATEMENTS: Record<Purpose, string> = {
  account:
    'Show the payments and approvals of this account in Kiwi Wallet. This costs nothing and moves no money.',
  metadata:
    'Keep encrypted names and settings of Kiwi Wallet. This costs nothing and moves no money.',
};

/** Reads the code for a sign-in. It becomes a part of what is signed, so it can be nothing but a code. */
export function readChallenge(value: unknown): Challenge {
  const { nonce, issuedAt, expiresAt } = readObject(value);
  const isTime = (time: unknown): time is string =>
    typeof time === 'string' && /^\d{4}(?:-\d\d){2}T\d\d(?::\d\d){2}Z$/.test(time);
  if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce))
    throw new ServerProblem('nonsense');
  if (!isTime(issuedAt) || !isTime(expiresAt)) throw new ServerProblem('nonsense');
  return { nonce, issuedAt, expiresAt };
}

/**
 * The text to sign, as in EIP-4361. The wallet writes it itself and takes only the code and the times from the
 * server. It names the server that the user has typed, so the signature is worthless for every other one.
 */
export function signInText(
  server: string,
  address: Address,
  purpose: Purpose,
  { nonce, issuedAt, expiresAt }: Challenge,
): string {
  const { host, origin } = new URL(server);
  return [
    `${host} wants you to sign in with your Ethereum account:`,
    address,
    '',
    STATEMENTS[purpose],
    '',
    `URI: ${origin}`,
    'Version: 1',
    'Chain ID: 1',
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`,
    `Expiration Time: ${expiresAt}`,
  ].join('\n');
}
