import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

import type { OtherDeviceView } from '../protocol.ts';
import { deviceLists, type Ending } from './devices.ts';
import type { InTurn } from './requests.ts';
import { changePart, readPart } from './settings.ts';
import { apply, collect, isSame, merge, readItems, writeItems } from './shared.ts';
import type { Items, SyncSettings } from './sync-settings.ts';

interface Needs {
  readonly openServices: (server: string) => sdk.Services;
  readonly now: () => number;
  /** The open wallet, or an error if it is locked. */
  readonly requireOpen: () => Promise<core.OpenWallet>;
  /** Changes the wallet and stores it. */
  readonly update: (change: (wallet: core.OpenWallet) => Promise<core.OpenWallet>) => Promise<null>;
  /** What to call this device on the others. */
  readonly nameDevice: () => Promise<string>;
}

export type Sync = ReturnType<typeof syncing>;

/** So often, another device can be faster before Kiwi gives up for now. */
const TRIES = 4;
/** A session that is about to end is not worth starting something with. */
const SOON = 60_000;

const hasCode = (error: unknown, code: sdk.ServicesErrorCode) =>
  error instanceof sdk.ServicesError && error.code === code;

/**
 * Exchanges names, settings and lists of connections with the other devices of the user. The server in between only
 * sees encrypted text: the key comes from the recovery phrase, which every device has and no server ever gets.
 */
export function syncing({ openServices, now, requireOpen, update, nameDevice }: Needs) {
  const devices = deviceLists({ now, requireOpen, update, nameDevice });
  const view = async () => core.viewWallet(await requireOpen());
  const turnOff = () => update((wallet) => changePart(wallet, 'sync', () => null));
  const save = (change: Partial<SyncSettings>) =>
    update((wallet) => changePart(wallet, 'sync', (sync) => sync && { ...sync, ...change }));

  /** Signs in for the wallet as a whole, with an address that is no account. */
  async function signIn(server: string): Promise<sdk.ServicesSession> {
    const services = openServices(server);
    const challenge = await services.challenge();
    const wallet = await requireOpen();
    const address = await core.syncAddress(wallet);
    const text = sdk.signInText(server, address, 'metadata', challenge);
    const signature = await core.signForSync(wallet, new TextEncoder().encode(text));
    return services.signIn(address, 'metadata', challenge, signature);
  }

  /** The session, or a new one if its time is over. If the server has ended it, the user wanted that. */
  async function withSession<T>(
    inTurn: InTurn,
    server: string,
    ask: (services: sdk.Services, session: sdk.ServicesSession) => Promise<T>,
  ): Promise<T | undefined> {
    let session = readPart(await view(), 'sync')?.session;
    if (!session) return undefined;
    if (session.expiresAt - now() < SOON) {
      const next = await signIn(server);
      await inTurn(() => save({ session: next }));
      session = next;
    }
    try {
      return await ask(openServices(server), session);
    } catch (error) {
      if (hasCode(error, 'services-signed-out')) await inTurn(turnOff);
      throw error;
    }
  }

  /** Takes over what the others have changed, and returns what all of them should have now. */
  async function takeOver(theirs: Items, version: number): Promise<Items | undefined> {
    let merged: Items | undefined;
    await update(async (wallet) => {
      const before = await core.viewWallet(wallet);
      const sync = readPart(before, 'sync');
      // Somebody has turned it off while the server was thinking.
      if (!sync) return wallet;
      const mine = collect(before);
      const wanted = merge(sync, before, theirs, version);
      merged = wanted;
      const next = isSame(wanted, mine) ? wallet : await apply(wallet, wanted);
      const here = collect(await core.viewWallet(next));
      const skipped = Object.keys(wanted).filter((key) => here[key] === undefined);
      const agreed = { version, base: theirs, skipped, syncedAt: now() };
      return changePart(next, 'sync', () => ({ ...sync, ...agreed }));
    });
    return merged;
  }

  /** One attempt. Says whether it is done, or whether another device was faster. */
  async function exchange(
    inTurn: InTurn,
    services: sdk.Services,
    session: sdk.ServicesSession,
    sync: SyncSettings,
  ): Promise<boolean> {
    const remote = await services.metadata(session);
    if (!remote && sync.version > 0) {
      // The user has deleted it on another device. Bringing it back would be the opposite of what they wanted.
      await services.leave(session);
      throw new sdk.ServicesError(
        'services-signed-out',
        'Another device has deleted these settings.',
      );
    }

    const version = remote?.version ?? 0;
    const theirs = remote
      ? readItems(await core.openFromSync(await requireOpen(), remote.contents, placeOf(version)))
      : {};
    const merged = await inTurn(() => takeOver(theirs, version));
    if (!merged || (remote && isSame(merged, theirs))) return true;
    const contents = await core.sealForSync(
      await requireOpen(),
      writeItems(merged),
      placeOf(version + 1),
    );
    try {
      await services.setMetadata(session, version, contents);
    } catch (error) {
      if (hasCode(error, 'services-conflict')) return false;
      throw error;
    }
    await inTurn(() => save({ version: version + 1, base: merged, syncedAt: now() }));
    return true;
  }

  /** Asks the server, as long as there is one and the user wants this. */
  async function ifOn<T>(
    inTurn: InTurn,
    ask: (services: sdk.Services, session: sdk.ServicesSession, sync: SyncSettings) => Promise<T>,
  ): Promise<T | undefined> {
    const { server } = readPart(await view(), 'services');
    if (server === null) return undefined;
    return withSession(inTurn, server, async (services, session) => {
      const sync = readPart(await view(), 'sync');
      return sync ? ask(services, session, sync) : undefined;
    });
  }

  /**
   * Brings this device and the others to the same state, and says what the others are connected with. `more` are
   * connections of theirs that the user has just ended. Does nothing if sync is off.
   */
  async function run(
    inTurn: InTurn,
    more: readonly Ending[] = [],
  ): Promise<readonly OtherDeviceView[]> {
    for (let tries = 0; tries < TRIES; tries++) {
      // The settings come first, because they show whether the user has deleted everything on another device.
      const isDone = await ifOn(inTurn, (services, session, sync) =>
        exchange(inTurn, services, session, sync),
      );
      if (isDone === undefined) return [];
      if (!isDone) continue;
      const others = await ifOn(inTurn, (services, session) =>
        devices.exchange(inTurn, services, session, more),
      );
      return others ?? [];
    }
    throw new sdk.ServicesError('services-conflict', 'Other devices are faster. Please try again.');
  }

  return {
    run,
    /** Tells the others what this device is connected with, if that is something new. */
    async tell(inTurn: InTurn): Promise<void> {
      const sync = readPart(await view(), 'sync');
      if (sync && (await devices.hasNews(sync))) await run(inTurn);
    },
    async start(inTurn: InTurn, server: string): Promise<void> {
      const session = await signIn(server);
      const device = crypto.randomUUID();
      const fresh = { session, device, told: '', version: 0, base: {}, skipped: [], syncedAt: 0 };
      await inTurn(() => update((wallet) => changePart(wallet, 'sync', () => fresh)));
      await run(inTurn);
    },
    /** Stops here, or on every device. Only the second one deletes what is on the server. */
    async stop(inTurn: InTurn, server: string, isEverywhere: boolean): Promise<null> {
      const sync = readPart(await view(), 'sync');
      const services = openServices(server);
      if (sync && isEverywhere) {
        await services.leave(sync.session).catch((error: unknown) => {
          if (!hasCode(error, 'services-signed-out')) throw error;
        });
      } else if (sync) {
        // Without an answer, the session ends by itself, and the list goes after a while. That is no reason to keep
        // going here.
        await services.deleteConnectedDapps(sync.session, sync.device).catch(() => null);
        await services.signOut(sync.session).catch(() => null);
      }
      return inTurn(turnOff);
    },
  };
}

const placeOf = (version: number): core.SyncPlace => ({ kind: 'settings', version });
