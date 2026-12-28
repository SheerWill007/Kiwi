import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

/** What Kiwi keeps in the encrypted wallet besides accounts. */
interface Parts {
  readonly networks: sdk.NetworkSettings;
  readonly tokens: sdk.TokenSettings;
  readonly activity: sdk.Activity;
}

const USUAL: Parts = { networks: sdk.DEFAULT_SETTINGS, tokens: {}, activity: [] };
const READ: { [P in keyof Parts]: (stored: unknown) => Parts[P] } = {
  networks: sdk.readSettings,
  tokens: sdk.readTokenSettings,
  activity: sdk.readActivity,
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
