import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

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
}

export type Sync = ReturnType<typeof syncing>;

/** So often, another device can be faster before Kiwi gives up for now. */
const TRIES = 4;
/** A session that is about to end is not worth starting something with. */
const SOON = 60_000;

const hasCode = (error: unknown, code: sdk.ServicesErrorCode) =>
  error instanceof sdk.ServicesError && error.code === code;

/**
 * Exchanges names and settings with the other devices of the user. The server in between only sees encrypted text:
 * the key comes from the recovery phrase, which every device has and no server ever gets.
 */
export function syncing({ openServices, now, requireOpen, update }: Needs) {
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
  async function exchange(inTurn: InTurn, server: string, sync: SyncSettings): Promise<boolean> {
    const services = openServices(server);
    let { session } = sync;
    if (session.expiresAt - now() < SOON) {
      const next = await signIn(server);
      await inTurn(() => save({ session: next }));
      session = next;
    }
    const remote = await services.metadata(session).catch(async (error: unknown) => {
      if (hasCode(error, 'services-signed-out')) await inTurn(turnOff);
      throw error;
    });
    if (!remote && sync.version > 0) {
      // The user has deleted it on another device. Bringing it back would be the opposite of what they wanted.
      await services.leave(session);
      await inTurn(turnOff);
      throw new sdk.ServicesError(
        'services-signed-out',
        'Another device has deleted these settings.',
      );
    }

    const version = remote?.version ?? 0;
    const theirs = remote
      ? readItems(await core.openFromSync(await requireOpen(), remote.contents, version))
      : {};
    const merged = await inTurn(() => takeOver(theirs, version));
    if (!merged || (remote && isSame(merged, theirs))) return true;
    const contents = await core.sealForSync(await requireOpen(), writeItems(merged), version + 1);
    try {
      await services.setMetadata(session, version, contents);
    } catch (error) {
      if (hasCode(error, 'services-conflict')) return false;
      throw error;
    }
    await inTurn(() => save({ version: version + 1, base: merged, syncedAt: now() }));
    return true;
  }

  /** Brings this device and the others to the same state. Does nothing if sync is off. */
  async function run(inTurn: InTurn): Promise<null> {
    for (let tries = 0; tries < TRIES; tries++) {
      const now = await view();
      const [{ server }, sync] = [readPart(now, 'services'), readPart(now, 'sync')];
      if (server === null || !sync || (await exchange(inTurn, server, sync))) return null;
    }
    throw new sdk.ServicesError('services-conflict', 'Other devices are faster. Please try again.');
  }

  return {
    run,
    async start(inTurn: InTurn, server: string): Promise<null> {
      const session = await signIn(server);
      const fresh = { session, version: 0, base: {}, skipped: [], syncedAt: 0 };
      await inTurn(() => update((wallet) => changePart(wallet, 'sync', () => fresh)));
      return run(inTurn);
    },
    /** Stops here, or on every device. Only the second one deletes what is on the server. */
    async stop(inTurn: InTurn, server: string, isEverywhere: boolean): Promise<null> {
      const sync = readPart(await view(), 'sync');
      if (sync) {
        const services = openServices(server);
        const ended = isEverywhere
          ? services.leave(sync.session)
          : // Without an answer, the session ends by itself. That is no reason to keep going here.
            services.signOut(sync.session).catch(() => null);
        await ended.catch((error: unknown) => {
          if (!hasCode(error, 'services-signed-out')) throw error;
        });
      }
      return inTurn(turnOff);
    },
  };
}
