import { type Channel, channelOf, isKey } from './channel.ts';
import { WalletConnectError } from './errors.ts';

/** What an app offers to a wallet: a line on which it is waiting with its question. */
export interface AppLink extends Channel {
  /** Milliseconds since 1970. */
  readonly expiresAt: number;
}

/** Apps wait this long for a wallet. */
const LIFETIME = 5 * 60_000;

/**
 * Reads the link that an app shows as a picture or lets the user copy (EIP-1328). It contains the key of the line, so
 * whoever sees it can listen and answer.
 */
export function readAppLink(text: string, now: number): AppLink {
  const [, topic, version, query] = /^wc:([^@?]*)@(\d+)\?(.*)$/.exec(text.trim()) ?? [];
  if (version === '1') {
    throw new WalletConnectError(
      'app-link-old',
      'This link is for the first version of WalletConnect, which was switched off in 2023.',
    );
  }
  const parts = new URLSearchParams(query);
  const key = parts.get('symKey');
  if (version !== '2' || !isKey(key) || parts.get('relay-protocol') !== 'irn') throw notALink();
  const channel = channelOf(key);
  // A character that got lost on the way would lead to a line on which nobody is waiting.
  if (channel.topic !== topic) throw notALink();

  const seconds = Number(parts.get('expiryTimestamp') ?? NaN);
  const expiresAt = Number.isSafeInteger(seconds) ? seconds * 1000 : now + LIFETIME;
  if (expiresAt <= now) {
    throw new WalletConnectError(
      'app-link-old',
      'This link is too old. Let the app make a new one, and copy that.',
    );
  }
  return { ...channel, expiresAt: Math.min(expiresAt, now + LIFETIME) };
}

const notALink = () =>
  new WalletConnectError(
    'app-link',
    'This is not a link from WalletConnect. It begins with “wc:” and is quite long.',
  );
