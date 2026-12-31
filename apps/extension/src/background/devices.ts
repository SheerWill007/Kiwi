import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

import type { OtherDeviceView } from '../protocol.ts';
import { leaveApp } from './linked-settings.ts';
import type { InTurn } from './requests.ts';
import { changePart, readPart } from './settings.ts';
import { keyOfAccount } from './shared.ts';
import { forgetSite } from './site-settings.ts';
import type { SyncSettings } from './sync-settings.ts';

/*
 * What the devices of a user tell each other about websites and apps. Every device writes one list, its own, and reads
 * the others. Only the device itself has a connection, so nobody else can end it: the others can only write into their
 * own lists that it should, and the device does that once the user has unlocked it.
 *
 * There is no key and no address of an account in here, only words such as `account 0`, as in shared.ts.
 */

const FORMAT = 1;
/** The server takes 64 KiB, and encrypting adds a little. */
const MOST = 60 * 1024;
/** The server sees how long a list is. In steps of this size, that says little about what is in it. */
const STEP = 1024;
const MOST_ENDINGS = 100;
/** So often, another window can be faster before Kiwi gives up for now. */
const TRIES = 4;
/** A list that is older than 90 days counts as one of a device that is gone. */
const FRESH = 30 * 24 * 60 * 60_000;

interface Connection {
  /** Stays the same as long as the connection does. The same website gets another one if it connects again. */
  readonly id: string;
  readonly kind: 'site' | 'app';
  /** What an app calls itself. Empty for a website. */
  readonly name: string;
  readonly origin: string | null;
  /** The account that it sees, or `null` if only this device has it. */
  readonly account: string | null;
  readonly since: number;
}

/** A connection of another device that the user has ended. */
export interface Ending {
  readonly device: string;
  readonly connection: string;
}

interface Told {
  /** What to call the device, such as "Chrome on Windows". */
  readonly name: string;
  readonly connections: readonly Connection[];
  readonly endings: readonly Ending[];
}

interface Other extends Told {
  readonly device: string;
  readonly toldAt: number;
}

interface Needs {
  readonly now: () => number;
  /** The open wallet, or an error if it is locked. */
  readonly requireOpen: () => Promise<core.OpenWallet>;
  /** Changes the wallet and stores it. */
  readonly update: (change: (wallet: core.OpenWallet) => Promise<core.OpenWallet>) => Promise<null>;
  readonly nameDevice: () => Promise<string>;
}

/** Everything that this device is connected with, the latest first. */
function collect(view: core.WalletView): Connection[] {
  const keyOf = (address: string) => {
    const account = view.accounts.find((one) => one.address === address);
    return (account && keyOfAccount(account)) ?? null;
  };
  const sites = Object.entries(readPart(view, 'sites')).map(
    ([origin, { account, connectedAt: since }]): Connection => ({
      id: `site ${origin} ${String(since)}`,
      kind: 'site',
      name: '',
      origin,
      account: keyOf(account),
      since,
    }),
  );
  const apps = Object.entries(readPart(view, 'linked').apps).map(
    ([topic, { name, origin, account, connectedAt: since }]): Connection => ({
      id: `app ${topic}`,
      kind: 'app',
      name,
      origin,
      account: keyOf(account),
      since,
    }),
  );
  return [...sites, ...apps].sort((one, other) => other.since - one.since);
}

function write(told: Told): string {
  let { connections } = told;
  for (;;) {
    const text = JSON.stringify({ format: FORMAT, ...told, connections });
    const { length } = new TextEncoder().encode(text);
    if (length <= MOST) return text + ' '.repeat(Math.ceil(length / STEP) * STEP - length);
    // The oldest ones have to stay out.
    connections = connections.slice(0, -1);
  }
}

/** Only the user's own devices can write such a list. But one of them may have a newer Kiwi, which writes another. */
function read(text: string): Told {
  const { format, name, connections, endings } = JSON.parse(text) as Record<string, unknown>;
  if (format !== FORMAT || typeof name !== 'string') throw new TypeError('This list is new to me.');
  return {
    name,
    connections: (connections as Connection[]).map(({ id, kind, origin, account, ...rest }) => {
      const isValid =
        [id, rest.name].every((text) => typeof text === 'string') &&
        [origin, account].every((text) => text === null || typeof text === 'string') &&
        ['site', 'app'].includes(kind) &&
        Number.isSafeInteger(rest.since);
      if (!isValid) throw new TypeError('This list is new to me.');
      return { id, kind, origin, account, name: rest.name, since: rest.since };
    }),
    endings: (endings as Ending[]).map(({ device, connection }) => ({ device, connection })),
  };
}

/** Changes when this device is connected in another way than before. */
async function summarize(connections: readonly Connection[]): Promise<string> {
  const text = new TextEncoder().encode(JSON.stringify(connections));
  const digest = await crypto.subtle.digest('SHA-256', text);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const isSame = (one: Ending) => (other: Ending) =>
  one.device === other.device && one.connection === other.connection;

export function deviceLists({ now, requireOpen, update, nameDevice }: Needs) {
  const view = async () => core.viewWallet(await requireOpen());
  const save = (change: Partial<SyncSettings>) =>
    update((wallet) => changePart(wallet, 'sync', (sync) => sync && { ...sync, ...change }));

  /** Ends connections of this device that the user has ended on another one. */
  const end = (ids: ReadonlySet<string>) =>
    update(async (wallet) => {
      const wanted = collect(await core.viewWallet(wallet)).filter(({ id }) => ids.has(id));
      if (wanted.length === 0) return wallet;
      const next = await changePart(wallet, 'sites', (sites) =>
        wanted.reduce(
          (left, { kind, origin }) =>
            kind === 'site' && origin !== null ? forgetSite(left, origin) : left,
          sites,
        ),
      );
      return changePart(next, 'linked', (linked) =>
        wanted.reduce(
          (left, { kind, id }) =>
            kind === 'app' ? leaveApp(left, id.replace('app ', ''), now()) : left,
          linked,
        ),
      );
    });

  /** One attempt. Returns nothing if another window was faster. */
  async function attempt(
    inTurn: InTurn,
    services: sdk.Services,
    session: sdk.ServicesSession,
    more: readonly Ending[],
  ): Promise<readonly OtherDeviceView[] | undefined> {
    const lists = await services.connectedDapps(session);
    // A server from before there were such lists.
    if (!lists) return [];
    const own = await inTurn(async () => {
      const sync = readPart(await view(), 'sync');
      if (sync?.device === '') await save({ device: crypto.randomUUID() });
      return readPart(await view(), 'sync')?.device;
    });
    // Somebody has turned it off while the server was thinking.
    if (own === undefined) return [];

    const wallet = await requireOpen();
    const opened = await Promise.all(
      lists.map(async ({ device, version, contents, updatedAt }) => {
        try {
          const place = { kind: 'connections', device, version } as const;
          const text = await core.openFromSync(wallet, contents, place);
          return [{ device, text, toldAt: updatedAt, ...read(text) }];
        } catch {
          // From a newer Kiwi, or damaged. The others still count.
          return [];
        }
      }),
    );
    const known = opened.flat();
    const others: readonly Other[] = known.filter(({ device }) => device !== own);

    const wishes = others.flatMap(({ endings }) => endings).filter(({ device }) => device === own);
    if (wishes.length > 0) {
      const ids = new Set(wishes.map(({ connection }) => connection));
      await inTurn(() => end(ids));
    }

    const mine = known.find(({ device }) => device === own);
    const stored = lists.find(({ device }) => device === own);
    const isLeft = (one: Ending) => {
      const other = others.find(({ device }) => device === one.device);
      // A list that this Kiwi cannot read may still have it.
      if (!other) return lists.some(({ device }) => device === one.device);
      return other.connections.some(({ id }) => id === one.connection);
    };
    const before = (mine?.endings ?? []).filter((one) => !more.some(isSame(one)));
    const endings = [...more, ...before].filter(isLeft).slice(0, MOST_ENDINGS);
    const connections = collect(await view());
    const text = write({ name: await nameDevice(), connections, endings });
    if (mine?.text !== text || now() - mine.toldAt > FRESH) {
      const version = stored?.version ?? 0;
      const place = { kind: 'connections', device: own, version: version + 1 } as const;
      const contents = await core.sealForSync(await requireOpen(), text, place);
      try {
        await services.setConnectedDapps(session, own, version, contents);
      } catch (error) {
        const isLate = error instanceof sdk.ServicesError && error.code === 'services-conflict';
        if (isLate) return undefined;
        throw error;
      }
    }
    const told = await summarize(connections);
    await inTurn(async () => {
      if (readPart(await view(), 'sync')?.told !== told) await save({ told });
    });
    return describe(await view(), others, endings);
  }

  return {
    /** Whether the others do not know yet what this device is connected with. */
    async hasNews(sync: SyncSettings): Promise<boolean> {
      return (await summarize(collect(await view()))) !== sync.told;
    },
    /**
     * Reads the lists of the other devices, does what they want from this one, and writes its own if that is no longer
     * right. `more` are connections of the others that the user has just ended.
     */
    async exchange(
      inTurn: InTurn,
      services: sdk.Services,
      session: sdk.ServicesSession,
      more: readonly Ending[] = [],
    ): Promise<readonly OtherDeviceView[]> {
      for (let tries = 0; tries < TRIES; tries++) {
        const others = await attempt(inTurn, services, session, more);
        if (others) return others;
      }
      throw new sdk.ServicesError('services-conflict', 'Please try again.');
    },
  };
}

function describe(
  view: core.WalletView,
  others: readonly Other[],
  endings: readonly Ending[],
): readonly OtherDeviceView[] {
  const nameOf = (key: string | null) =>
    view.accounts.find((account) => key !== null && keyOfAccount(account) === key)?.name ?? null;
  return others.map(({ device, name, toldAt, connections }) => ({
    device,
    name,
    toldAt,
    connections: connections.map(({ id, account, ...rest }) => ({
      ...rest,
      id,
      account: nameOf(account),
      isEnding: endings.some(isSame({ device, connection: id })),
    })),
  }));
}
