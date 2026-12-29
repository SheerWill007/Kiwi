import type { Ask } from '@kiwi-wallet/blockchain-sdk';
import { useEffect, useState } from 'react';

// This site finds and asks Kiwi exactly like any other website does. It gets no special treatment, and needs none.

/** What a wallet offers to websites, as in EIP-1193. */
export interface Provider {
  request(input: {
    readonly method: string;
    readonly params?: readonly unknown[];
  }): Promise<unknown>;
  on(event: string, listener: (value: unknown) => void): unknown;
  removeListener(event: string, listener: (value: unknown) => void): unknown;
}

interface Announcement {
  readonly info: { readonly rdns: string };
  readonly provider: Provider;
}

const KIWI = 'app.vercel.kiwiwallet';

/** Asks which wallets there are, as in EIP-6963, and takes Kiwi. */
export function useKiwi(): Provider | undefined {
  const [found, setFound] = useState<Announcement>();
  useEffect(() => {
    const listen = (event: Event) => {
      const { detail } = event as CustomEvent<Announcement>;
      if (detail.info.rdns === KIWI) setFound(detail);
    };
    window.addEventListener('eip6963:announceProvider', listen);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    return () => {
      window.removeEventListener('eip6963:announceProvider', listen);
    };
  }, []);
  return found?.provider;
}

export interface Connection {
  /** The account that the user has chosen for this site. Absent until they have. */
  readonly account: string | undefined;
  /** The network that this site uses. The extension itself may use another one. */
  readonly chainId: number;
}

const readAccount = (value: unknown) => {
  const [account] = Array.isArray(value) ? (value as unknown[]) : [];
  return typeof account === 'string' ? account : undefined;
};

/** What Kiwi shows this site, now and after every change. Absent until Kiwi has answered. */
export function useConnection(provider: Provider): Connection | undefined {
  const [account, setAccount] = useState<{ readonly address: string | undefined }>();
  const [chainId, setChainId] = useState<number>();
  useEffect(() => {
    const onAccounts = (value: unknown) => {
      setAccount({ address: readAccount(value) });
    };
    const onChain = (value: unknown) => {
      setChainId(Number(value));
    };
    provider.on('accountsChanged', onAccounts);
    provider.on('chainChanged', onChain);
    provider.request({ method: 'eth_accounts' }).then(onAccounts, () => {
      onAccounts([]);
    });
    provider.request({ method: 'eth_chainId' }).then(onChain, () => undefined);
    return () => {
      provider.removeListener('accountsChanged', onAccounts);
      provider.removeListener('chainChanged', onChain);
    };
  }, [provider]);
  return account && chainId !== undefined ? { account: account.address, chainId } : undefined;
}

/** Lets the functions of blockchain-sdk ask through Kiwi. This site itself cannot connect to anything. */
export const askThrough =
  (provider: Provider): Ask =>
  async (method, params, read) =>
    read(await provider.request({ method, params }));

const NO = 4001;
const BUSY = -32002;

/** What went wrong, in words for the user. */
export function explain(error: unknown): string {
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === NO) return 'You said no in Kiwi.';
  if (code === BUSY) return 'Kiwi is already asking you something. Look for its window.';
  return typeof message === 'string' && message !== '' ? message : 'Something went wrong.';
}
