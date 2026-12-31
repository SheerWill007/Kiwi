import type { Address } from '@kiwi-wallet/shared-types';
import { isKey, type Needs } from '@kiwi-wallet/walletconnect';

/** An app that is connected through WalletConnect, and what the user has allowed it. */
export interface LinkedApp {
  /** Encrypts everything between the app and Kiwi. Whoever has it can speak for either of them. */
  readonly key: string;
  /** Kiwi's public half of the secret for that key. The app needs it once, to work out the same key. */
  readonly publicKey: string;
  /** What it calls itself. */
  readonly name: string;
  /** Where it says that it is at home, or `null` if that is no website. */
  readonly origin: string | null;
  /** The only account that it may know. */
  readonly account: Address;
  /** The networks that it may use. */
  readonly chainIds: readonly number[];
  /** What it cannot do without. It wants to hear that again with every change. */
  readonly needs: Pick<Needs, 'methods' | 'events'>;
  /** Milliseconds since 1970. */
  readonly connectedAt: number;
  /** When it is over, unless the user has said yes to something until then. */
  readonly expiresAt: number;
  /** What the app has heard last, or `null` before it has heard anything. */
  readonly told: Told | null;
}

interface Told {
  readonly account: Address;
  readonly chainIds: readonly number[];
  readonly expiresAt: number;
  /** The number of the first message. If the app does not accept that one, it is not connected. */
  readonly first: number;
}

export interface LinkedSettings {
  /** Makes the name by which the relay knows this wallet. Empty while there is nothing to talk about. */
  readonly seed: string;
  /** By the line on which they talk. */
  readonly apps: Readonly<Record<string, LinkedApp>>;
  /** Apps that the user has disconnected, and that do not know it yet. */
  readonly leaving: Readonly<Record<string, { readonly key: string; readonly since: number }>>;
}

export const NO_APPS: LinkedSettings = { seed: '', apps: {}, leaving: {} };

/** Far more than anybody uses. Kiwi listens for all of them. */
export const MAX_APPS = 30;

export const findApp = ({ apps }: LinkedSettings, topic: string): LinkedApp | undefined =>
  Object.hasOwn(apps, topic) ? apps[topic] : undefined;

const without = <T>(all: Readonly<Record<string, T>>, topic: string): Readonly<Record<string, T>> =>
  Object.fromEntries(Object.entries(all).filter(([one]) => one !== topic));

/** The functions from here on take the settings and return a changed copy. */
export const saveApp = (linked: LinkedSettings, topic: string, app: LinkedApp): LinkedSettings => ({
  ...linked,
  apps: { ...linked.apps, [topic]: app },
});

/** Changes an app, if it is still there. */
export function changeApp(
  linked: LinkedSettings,
  topic: string,
  change: (app: LinkedApp) => LinkedApp,
): LinkedSettings {
  const app = findApp(linked, topic);
  return app ? saveApp(linked, topic, change(app)) : linked;
}

/** The app itself has left, so nobody has to tell it. */
export const forgetApp = (linked: LinkedSettings, topic: string): LinkedSettings => ({
  ...linked,
  apps: without(linked.apps, topic),
});

/** From now on, nothing that this app says counts. All that is left is to tell it. */
export function leaveApp(linked: LinkedSettings, topic: string, now: number): LinkedSettings {
  const app = findApp(linked, topic);
  if (!app) return linked;
  const leaving = { ...linked.leaving, [topic]: { key: app.key, since: now } };
  return { ...forgetApp(linked, topic), leaving };
}

export const noteFarewell = (linked: LinkedSettings, topic: string): LinkedSettings => ({
  ...linked,
  leaving: without(linked.leaving, topic),
});

/** Reads settings that were stored earlier, and leaves out what cannot be read. */
export function readLinked(stored: unknown): LinkedSettings {
  const { seed, apps, leaving } = stored as LinkedSettings;
  if (seed !== '' && !isKey(seed)) throw new TypeError('These settings cannot be read.');
  const readable = <T>(all: Readonly<Record<string, T>>, isValid: (one: T) => boolean) =>
    Object.fromEntries(
      Object.entries(all).filter(([topic, one]) => {
        try {
          return isKey(topic) && isValid(one);
        } catch {
          return false;
        }
      }),
    );
  return {
    seed,
    apps: readable(apps, isApp),
    leaving: readable(leaving, ({ key, since }) => isKey(key) && Number.isSafeInteger(since)),
  };
}

const isApp = ({ key, publicKey, name, origin, account, chainIds, needs, ...rest }: LinkedApp) =>
  [key, publicKey].every(isKey) &&
  typeof name === 'string' &&
  (origin === null || typeof origin === 'string') &&
  typeof account === 'string' &&
  [...chainIds, rest.connectedAt, rest.expiresAt].every(Number.isSafeInteger) &&
  [...needs.methods, ...needs.events].every((word) => typeof word === 'string') &&
  (rest.told === null || [...rest.told.chainIds, rest.told.first].every(Number.isSafeInteger));
