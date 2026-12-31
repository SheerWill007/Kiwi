import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

import { type LinkedSettings, NO_APPS, readLinked } from './linked-settings.ts';
import { readSites, type Sites } from './site-settings.ts';
import { readSync, type SyncSettings } from './sync-settings.ts';

/** What Kiwi keeps in the encrypted wallet besides accounts. */
interface Parts {
  readonly networks: sdk.NetworkSettings;
  readonly tokens: sdk.TokenSettings;
  readonly nfts: sdk.NftSettings;
  readonly activity: sdk.Activity;
  readonly services: sdk.ServicesSettings;
  /** `null` while this device exchanges nothing with others. */
  readonly sync: SyncSettings | null;
  /** The websites that may see an account. */
  readonly sites: Sites;
  /** The apps that may, through WalletConnect. */
  readonly linked: LinkedSettings;
}

const USUAL: Parts = {
  networks: sdk.DEFAULT_SETTINGS,
  tokens: {},
  nfts: {},
  activity: [],
  services: sdk.DEFAULT_SERVICES,
  sync: null,
  sites: {},
  linked: NO_APPS,
};
const READ: { [P in keyof Parts]: (stored: unknown) => Parts[P] } = {
  networks: sdk.readSettings,
  tokens: sdk.readTokenSettings,
  nfts: sdk.readNftSettings,
  activity: sdk.readActivity,
  services: sdk.readServicesSettings,
  sync: readSync,
  sites: readSites,
  linked: readLinked,
};

/**
 * One part of the settings. If this version of Kiwi cannot read it, it starts over with the usual one: a problem
 * with a network or a token must never keep anybody from their accounts.
 */
export function readPart<P extends keyof Parts>(
  { settings }: Pick<core.WalletView, 'settings'>,
  name: P,
): Parts[P] {
  const stored = settings[name];
  if (stored === undefined) return USUAL[name];
  try {
    return READ[name](stored);
  } catch {
    return USUAL[name];
  }
}

export async function changePart<P extends keyof Parts>(
  wallet: core.OpenWallet,
  name: P,
  change: (part: Parts[P]) => Parts[P],
): Promise<core.OpenWallet> {
  const { settings } = await core.viewWallet(wallet);
  return core.saveSettings(wallet, { ...settings, [name]: change(readPart({ settings }, name)) });
}
