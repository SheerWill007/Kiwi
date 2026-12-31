import type { App } from '../../../packages/walletconnect/test/fake-app.ts';
import { openKiwi } from './open-sites.ts';

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
export const [ETHEREUM, OPTIMISM, POLYGON, BASE, AVALANCHE] = [1, 10, 137, 8453, 43114];
export const ALICE = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
export const ETHER = 10n ** 18n;

/** Kiwi with a WalletConnect in memory, and what a user does with it. */
export async function openLinked() {
  const kiwi = await openKiwi({ hasWalletConnect: true });
  const waiting = () => kiwi.tell('getSiteRequest', {});
  return {
    kiwi,
    waiting,
    /** Says yes to what is waiting. */
    async accept(choice = '') {
      const request = await waiting();
      await kiwi.tell('acceptSiteRequest', { id: request?.id ?? '', choice });
      await kiwi.rest();
    },
    async reject(isIgnored = false) {
      await kiwi.tell('rejectSiteRequest', { id: (await waiting())?.id ?? '', isIgnored });
      await kiwi.rest();
    },
    linked: () => kiwi.tell('getLinkedApps', {}),
    /** What came of a promise by now. */
    async soon<T>(promise: Promise<T>) {
      await kiwi.rest();
      return Promise.race([
        promise,
        new Promise((resolve) => setTimeout(resolve, 0, 'nothing yet')),
      ]);
    },
  };
}
export type LinkedTools = Awaited<ReturnType<typeof openLinked>>;

export const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );
export const accountsOf = (app: App) => app.allowed?.namespaces['eip155']?.['accounts'] ?? [];
