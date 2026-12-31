import { loadHintKey, openRelay } from '@kiwi-wallet/walletconnect';

import { type AppOptions, openApp } from '../../../packages/walletconnect/test/fake-app.ts';
import { fakeHints } from '../../../packages/walletconnect/test/fake-hints.ts';
import { FakeRelay } from '../../../packages/walletconnect/test/fake-relay.ts';

/** WalletConnect's servers, and the computer that Kiwi runs on. */
export function fakeWalletConnect(now: () => number) {
  const relay = new FakeRelay();
  const hints = fakeHints(now);
  const notes = {
    /** Whether the browser looks after the connection for Kiwi. */
    isWatched: false,
    /** How often it has asked for the key that recognises hints. */
    keys: 0,
  };
  const own = relay.computer();
  const { WebSocket } = own;
  const way = {
    open: (options: Pick<Parameters<typeof openRelay>[0], 'seed' | 'onMessage' | 'onEnd'>) =>
      openRelay({ ...options, address: 'wss://relay.example', projectId: 'kiwi', WebSocket, now }),
    loadHintKey: () => {
      notes.keys++;
      const fetch = () => Promise.resolve(new Response(JSON.stringify(hints.answer())));
      return loadHintKey('https://verify.example', { fetch });
    },
    keepWatch: (isNeeded: boolean) => {
      notes.isWatched = isNeeded;
    },
  };
  /** An app on another computer that wants to talk to Kiwi. */
  const app = (options: Partial<AppOptions> = {}) =>
    openApp({ WebSocket: relay.computer().WebSocket, now, ...options });
  return { relay, hints, notes, way, app, drop: own.drop };
}
