import { buttonVariants, cn, SeedMark } from '@kiwi-wallet/ui';
import { useEffect } from 'react';
import { Link } from 'react-router';

import { checkConnection, useOpenWallet, useWallet } from './wallet.ts';

/** The network in use. */
export function useNetwork() {
  const { network, networks } = useOpenWallet();
  const inUse = networks.find(({ chainId }) => chainId === network);
  if (!inUse) throw new Error('The network in use is not in the list.');
  return inUse;
}

/** Only the host. The rest of an address often holds a personal key, and somebody may be looking. */
export const hostOf = (server: string) => new URL(server).host;

/** Keeps track of whether the network in use can be reached. */
export function useConnectionCheck() {
  const { chainId, servers } = useNetwork();
  const server = servers.join(' ');
  useEffect(() => {
    const check = () => void checkConnection();
    check();
    window.addEventListener('online', check);
    return () => {
      window.removeEventListener('online', check);
    };
  }, [chainId, server]);
}

const CONNECTION = {
  connecting: { text: 'connecting', className: 'animate-pulse text-edge' },
  works: { text: 'connected', className: 'text-kiwi' },
  failed: { text: 'not connected', className: 'text-amber' },
} as const;

/** The network in use, on every screen, because money sent on the wrong one can be lost. */
export function NetworkLink() {
  const { name } = useNetwork();
  const { text, className } = CONNECTION[useWallet(({ connection }) => connection)];
  return (
    <Link
      to="/networks"
      aria-label={`Network: ${name}, ${text}`}
      title={`${name}, ${text}`}
      className={cn(buttonVariants({ variant: 'quiet', size: 'small' }), 'min-w-0 shrink px-2')}
    >
      <SeedMark className={cn('h-3 w-auto!', className)} />
      <span className="truncate">{name}</span>
    </Link>
  );
}
