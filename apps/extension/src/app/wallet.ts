import { useEffect } from 'react';
import { create } from 'zustand';

import type {
  Answer,
  Fields,
  NftsView,
  NftView,
  RequestName,
  Review,
  WalletState,
} from '../protocol.ts';
import { send } from './client.ts';
import { forgetPictures } from './pictures.ts';

/** What the user typed into the form for a transfer. */
export interface Wish {
  readonly chainId: number;
  readonly to: string;
  /** The address of a token, or the key of an NFT. */
  readonly token: string;
  readonly amount: string;
}

interface WalletStore {
  /** Absent until the service worker has answered for the first time. */
  readonly state: WalletState | undefined;
  /** Whether the service worker could not even say what state the wallet is in. */
  readonly hasFailed: boolean;
  /** Whether the network in use can be reached. */
  readonly connection: 'connecting' | 'works' | 'failed';
  /** Whether a request that takes a while is running. Only the ring uses this. */
  readonly isBusy: boolean;
  /** How many seeds of the ring are lit. */
  readonly lit: number;
  /** Where to go once a new or imported wallet is open. */
  readonly next: string;
  /** A transfer that waits for the user's approval. */
  readonly review: Review | undefined;
  /** What it was made from, in case the user goes back to change something. */
  readonly wish: Wish | undefined;
  /** The NFTs that were loaded, for one account on one network. */
  readonly gallery: { readonly place: string; readonly pages: readonly NftsView[] } | undefined;
  /** The one that the user has opened. */
  readonly chosen: { readonly place: string; readonly nft: NftView } | undefined;
  /** The recovery phrase, only while the user is writing it down. */
  readonly words: readonly string[] | undefined;
}

export const useWallet = create<WalletStore>(() => ({
  state: undefined,
  hasFailed: false,
  connection: 'connecting',
  isBusy: false,
  lit: 0,
  next: '/',
  review: undefined,
  wish: undefined,
  gallery: undefined,
  chosen: undefined,
  words: undefined,
}));

/** What a page may only know while the wallet is open. */
const SECRET = {
  review: undefined,
  wish: undefined,
  gallery: undefined,
  chosen: undefined,
  words: undefined,
} satisfies Partial<WalletStore>;

/** The open wallet. Only screens that need one use this, and they are only shown while it is open. */
export function useOpenWallet() {
  const state = useWallet((store) => store.state);
  if (state?.status !== 'unlocked') throw new Error('This screen needs an open wallet.');
  return state;
}

export async function refresh(): Promise<void> {
  try {
    const state = await send('getState', {});
    useWallet.setState({ state, hasFailed: false });
    if (state.status !== 'unlocked') {
      useWallet.setState(SECRET);
      forgetPictures();
    }
  } catch {
    useWallet.setState({ hasFailed: true });
  }
}

/** Asks for a change, then shows the result. Also after a failure, because the wallet may be locked by now. */
export async function request<N extends RequestName>(
  name: N,
  fields: Fields<N>,
): Promise<Answer<N>> {
  try {
    return await send(name, fields);
  } finally {
    await refresh();
  }
}

/** For controls outside a form, which have no place for an error. What the page shows next explains it. */
export function ask<N extends RequestName>(name: N, fields: Fields<N>): void {
  request(name, fields).catch(() => undefined);
}

/** Looks for changes from the user's other devices, whenever a page of the open wallet appears. */
export function useCatchUp(): void {
  const isOn = useWallet(
    ({ state }) => state?.status === 'unlocked' && typeof state.services?.syncedAt === 'number',
  );
  useEffect(() => {
    // The settings say when it last worked, and offer to try again.
    if (isOn) send('syncNow', {}).catch(() => undefined);
  }, [isOn]);
}

let checks = 0;

/** Finds out whether the network in use can be reached. */
export async function checkConnection(): Promise<void> {
  const check = ++checks;
  useWallet.setState({ connection: 'connecting' });
  const connection = await send('getLatestBlock', {}).then(
    () => 'works' as const,
    () => 'failed' as const,
  );
  // The user may have switched to another network in the meantime.
  if (check === checks) useWallet.setState({ connection });
}

const ACTIVITY_INTERVAL = 20_000;

/** Follows changes made in other windows or by the auto-lock, and tells the lock that the user is here. */
export function watchWallet(): () => void {
  const onChange = () => void refresh();
  chrome.storage.local.onChanged.addListener(onChange);

  let last = 0;
  const onActivity = () => {
    if (Date.now() - last < ACTIVITY_INTERVAL) return;
    last = Date.now();
    if (useWallet.getState().state?.status !== 'unlocked') return;
    // If this fails, the wallet locks earlier. That does no harm.
    send('touch', {}).catch(() => undefined);
  };
  window.addEventListener('pointerdown', onActivity);
  window.addEventListener('keydown', onActivity);

  return () => {
    chrome.storage.local.onChanged.removeListener(onChange);
    window.removeEventListener('pointerdown', onActivity);
    window.removeEventListener('keydown', onActivity);
  };
}
