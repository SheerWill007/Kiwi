import * as wc from '@kiwi-wallet/walletconnect';

import type { WalletConnectWay } from './linked-apps.ts';

/** Filled in when the extension is built. vite.config.ts says with what. */
declare const __WALLETCONNECT__: {
  /** Names whoever has built this copy of Kiwi. It is public, like everything in an extension. */
  readonly projectId: string;
  readonly relay: string;
  readonly verify: string;
};

/** The way to WalletConnect's servers, or `null` if this copy of Kiwi was built without an ID for them. */
export function walletConnectWay(
  keepWatch: WalletConnectWay['keepWatch'],
): WalletConnectWay | null {
  const { projectId, relay, verify } = __WALLETCONNECT__;
  if (projectId === '') return null;
  return {
    open: (options) => wc.openRelay({ ...options, address: relay, projectId }),
    loadHintKey: () => wc.loadHintKey(verify),
    keepWatch,
  };
}
