import type { Address } from '@kiwi-wallet/shared-types';

/** What the user has allowed a website. */
export interface Site {
  /** The only account that the website may know. */
  readonly account: Address;
  /** The network that the website uses. The wallet itself may be on another one. */
  readonly chainId: number;
  /** Milliseconds since 1970. */
  readonly connectedAt: number;
}

/**
 * By origin, exactly as the browser writes it. Another name, another port or no encryption is another website. The
 * functions here take the list and return a changed copy.
 */
export type Sites = Readonly<Record<string, Site>>;

/** Far more than anybody uses. The list is encrypted again after every change, so it must not grow forever. */
const MAX_SITES = 200;

export const findSite = (sites: Sites, origin: string): Site | undefined =>
  Object.hasOwn(sites, origin) ? sites[origin] : undefined;

/** Connects a website, or changes what it was allowed. If there are too many, the oldest has to connect again. */
export function saveSite(sites: Sites, origin: string, site: Site): Sites {
  const others = Object.entries(sites)
    .filter(([one]) => one !== origin)
    .sort(([, one], [, other]) => other.connectedAt - one.connectedAt)
    .slice(0, MAX_SITES - 1);
  return Object.fromEntries([...others, [origin, site]]);
}

export const forgetSite = (sites: Sites, origin: string): Sites =>
  Object.fromEntries(Object.entries(sites).filter(([one]) => one !== origin));

/** Reads a list that was stored earlier, and leaves out what cannot be read. */
export function readSites(stored: unknown): Sites {
  if (typeof stored !== 'object' || stored === null) throw new TypeError('No list of websites.');
  return Object.fromEntries(
    Object.entries(stored).flatMap(([origin, value]: [string, unknown]) => {
      const { account, chainId, connectedAt } = (value ?? {}) as Partial<Site>;
      const isValid =
        isSiteOrigin(origin) &&
        typeof account === 'string' &&
        Number.isSafeInteger(chainId) &&
        Number.isSafeInteger(connectedAt);
      return isValid ? [[origin, { account, chainId, connectedAt } as Site]] : [];
    }),
  );
}

const ON_THIS_COMPUTER = ['localhost', '127.0.0.1'];

/**
 * Websites that Kiwi talks to: with HTTPS, or on this computer. Without encryption, anybody on the way could change
 * what a website asks for. The manifest says the same, and this makes sure of it.
 */
export function isSiteOrigin(origin: unknown): origin is string {
  if (typeof origin !== 'string' || !URL.canParse(origin)) return false;
  const url = new URL(origin);
  const isSafe =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && ON_THIS_COMPUTER.includes(url.hostname));
  return isSafe && url.origin === origin;
}
