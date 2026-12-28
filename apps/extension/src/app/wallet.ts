import { create } from 'zustand';

import type { Answer, Fields, RequestName, WalletState } from '../protocol.ts';
import { send } from './client.ts';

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
  words: undefined,
}));

/** The open wallet. Only screens that need one use this, and they are only shown while it is open. */
export function useOpenWallet() {
  const state = useWallet((store) => store.state);
  if (state?.status !== 'unlocked') throw new Error('This screen needs an open wallet.');
  return state;
}

export async function refresh(): Promise<void> {
  try {
    const state = await send('getState', {});
    const words = state.status === 'unlocked' ? useWallet.getState().words : undefined;
    useWallet.setState({ state, words, hasFailed: false });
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
