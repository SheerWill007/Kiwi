import * as sdk from '@kiwi-wallet/blockchain-sdk';
import { type Hint, type Proposal, readChain } from '@kiwi-wallet/walletconnect';

import type { AskerView, SiteCaution, SiteWish } from '../protocol.ts';
import { checkName } from './site-messages.ts';

const MAX_NAME = 60;
/** Nobody reads a longer list of networks that Kiwi does not have. */
const MAX_MISSING = 3;

/** How an app introduces itself. Nobody can say whether it is true. */
export function introduce({ name, url }: Pick<Proposal, 'name' | 'url'>): {
  readonly name: string;
  readonly origin: string | null;
} {
  const home = URL.canParse(url) ? new URL(url) : undefined;
  const isWebsite = home !== undefined && ['https:', 'http:'].includes(home.protocol);
  return { name: sdk.cleanText(name, MAX_NAME), origin: isWebsite ? home.origin : null };
}

/** The networks that an app can use and that the user has, and what is in the way if that is not enough. */
export function sharedNetworks(
  { chains, needs }: Pick<Proposal, 'chains' | 'needs'>,
  networks: sdk.NetworkSettings,
): { readonly chainIds: readonly number[]; readonly missing: readonly string[] } {
  // An app that names no network at all works with any. It gets one, and can ask for more later.
  if (chains.length === 0) return { chainIds: [networks.selected], missing: [] };
  const known = sdk.listNetworks(networks).map(({ chainId }) => chainId);
  const find = (chain: string) => known.find((chainId) => chainId === readChain(chain));
  const chainIds = chains.flatMap((chain) => find(chain) ?? []);
  const needed = chainIds.length === 0 ? chains : needs.chains;
  const missing = needed.filter((chain) => find(chain) === undefined).slice(0, MAX_MISSING);
  return { chainIds, missing };
}

/** What the user has to decide about when an app wants to connect. */
export function describeLink(
  proposal: Proposal,
  networks: sdk.NetworkSettings,
): Extract<SiteWish, { kind: 'link' }> {
  const { chainIds, missing } = sharedNetworks(proposal, networks);
  const { origin } = introduce(proposal);
  return {
    kind: 'link',
    networks: chainIds.map((chainId) => sdk.findNetwork(networks, chainId).name),
    missing,
    cautions: origin === null ? [] : checkName(origin),
  };
}

/** What WalletConnect's server knows. It is good for a warning, and no reason to trust somebody. */
export function compareHint(origin: string | null, hint: Hint): SiteCaution[] {
  const cautions: SiteCaution[] = [];
  if (hint.isScam) cautions.push({ kind: 'reported', isDangerous: true });
  if (origin === null || !isSameHome(origin, hint.origin)) {
    cautions.push({ kind: 'seen-elsewhere', isDangerous: true, of: new URL(hint.origin).host });
  }
  return cautions;
}

/** Many apps name `swap.example` and run at `app.swap.example`. */
function isSameHome(one: string, other: string): boolean {
  const [first, second] = [new URL(one).hostname, new URL(other).hostname];
  return first === second || first.endsWith(`.${second}`) || second.endsWith(`.${first}`);
}

export const asView = (app: ReturnType<typeof introduce>): AskerView => ({
  kind: 'app',
  name: app.name,
  origin: app.origin,
});
