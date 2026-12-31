import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

import type { Address, Hex } from '@kiwi-wallet/shared-types';

import type { Review, SiteCaution } from '../protocol.ts';
import { aboutFee, aboutToken, aboutWork, NATIVE_DECIMALS } from './cautions.ts';
import { type Handlers, type InTurn, Later, ServiceError } from './requests.ts';
import { changePart, readPart } from './settings.ts';
import type { Draft, ItemNames, WalletStorage } from './storage.ts';

type TransferRequests = Pick<
  Handlers,
  | 'addToken'
  | 'approve'
  | 'findKiwi3Money'
  | 'followActivity'
  | 'getActivity'
  | 'getBalances'
  | 'getTokens'
  | 'hideToken'
  | 'lookUpToken'
  | 'prepareNftRevoke'
  | 'prepareNftTransfer'
  | 'prepareReplacement'
  | 'prepareRevoke'
  | 'prepareTransfer'
>;

interface Needs {
  readonly storage: WalletStorage;
  readonly connections: sdk.Connections;
  readonly now: () => number;
  /** The open wallet, or an error if it is locked. */
  readonly requireOpen: () => Promise<core.OpenWallet>;
  /** Changes the wallet and stores it. */
  readonly update: (change: (wallet: core.OpenWallet) => Promise<core.OpenWallet>) => Promise<null>;
  /** Tells the optional server about a transaction, if there is one. */
  readonly follow: (inTurn: InTurn, sent: sdk.Sent) => Promise<void>;
}

/** Fees change. After this time, a transaction has to be prepared again. */
const DRAFT_LIFETIME = 5 * 60_000;
/** The only network that Kiwi 3.0 made accounts for. */
const KIWI3_NETWORK = 1;

/** What became of a transaction right after it was sent. The activity knows more later. */
export interface Outcome {
  readonly hash: Hex;
  readonly isRefused: boolean;
}

/** Balances, tokens, and everything on the way from a wish to a confirmed transaction. */
export function transferRequests(needs: Needs) {
  const { storage, connections, now, requireOpen, update, follow: tellServer } = needs;

  /** The account and the network in use, and what Kiwi knows about them. */
  async function here() {
    const view = await core.viewWallet(await requireOpen());
    const networks = readPart(view, 'networks');
    const network = sdk.findNetwork(networks, networks.selected);
    return {
      networks,
      network,
      ask: connections.to(network),
      account: view.selected,
      ownAccounts: view.accounts.map(({ address }) => address),
      tokens: readPart(view, 'tokens'),
      activity: readPart(view, 'activity'),
    };
  }

  /** Keeps a transaction until the user has decided, and describes exactly that transaction. */
  async function review(
    kind: Review['kind'],
    // From before the servers were asked. The user may have switched to another network since.
    network: sdk.Network,
    tokens: readonly sdk.TokenView[],
    { transaction, fee, highestFee }: sdk.Priced,
    cautions: readonly SiteCaution[],
    { site = null, isClaimed, names }: Partial<Pick<Draft, 'site' | 'isClaimed' | 'names'>> = {},
  ): Promise<Review> {
    // The wallet may have been locked since.
    await requireOpen();
    const { token: address } = sdk.describeTransaction(transaction);
    const token = tokens.find((one) => one.address === address) ?? null;
    // Without its decimals, nobody could say how much it is. A website may have wanted something with such a token.
    if (address !== null && !token && site === null) {
      throw new sdk.TransferError('token', 'This token is not in your list.');
    }
    const { kind: does, recipient, amount, ...about } = describe(transaction, token, names);
    const id = crypto.randomUUID();
    const packed = sdk.packTransaction(transaction);
    const shown = token && plainToken(token);
    await storage.remember('draft', {
      id,
      transaction: packed,
      token: shown,
      ...(names && { names }),
      site,
      ...(isClaimed && { isClaimed }),
      createdAt: now(),
    });
    return {
      id,
      kind,
      does,
      chainId: transaction.chainId,
      from: transaction.from,
      recipient,
      token,
      amount: sdk.formatAmount(amount, token?.decimals ?? NATIVE_DECIMALS),
      symbol: token?.symbol ?? network.symbol,
      item: about.item ?? null,
      collection: about.collection ?? null,
      fee: sdk.formatAmount(fee, NATIVE_DECIMALS),
      highestFee: sdk.formatAmount(highestFee, NATIVE_DECIMALS),
      cautions,
    };
  }

  /** Signs a transaction that the user has approved. From then on, it is part of the activity. */
  async function signDraft(
    place: 'draft' | 'siteDraft',
    id: string,
    chainId: number,
  ): Promise<sdk.Sent> {
    const wallet = await requireOpen();
    const draft = await storage.recall(place);
    const isUsable = draft?.id === id && now() - draft.createdAt < DRAFT_LIFETIME;
    // Whatever happens next, nobody can approve this a second time.
    await storage.forget(place);
    if (!isUsable) {
      throw new ServiceError('expired', 'This is out of date. Please start again.');
    }
    const transaction = sdk.unpackTransaction(draft.transaction);
    // wallet-core refuses one that is for another network, or from an account that is not in the wallet.
    const { raw, hash } = await core.signTransaction(wallet, transaction, chainId);
    const { amount, ...described } = describe(transaction, draft.token, draft.names);
    const sent: sdk.Sent = {
      hash,
      chainId: transaction.chainId,
      from: transaction.from,
      nonce: transaction.nonce,
      ...described,
      token: draft.token,
      amount: amount.toString(),
      sentAt: now(),
      approval: id,
      status: 'pending',
      ...(draft.site === null ? {} : { site: draft.site }),
      ...(draft.isClaimed && { isClaimed: draft.isClaimed }),
      open: { raw, transaction: draft.transaction },
    };
    // Before it is sent. If the browser stops now, Kiwi still knows about it and can find out more later.
    await update((open) => changePart(open, 'activity', (activity) => sdk.addSent(activity, sent)));
    return sent;
  }

  /**
   * Signs a transaction that the user has approved, and sends it. `place` is where it waits for that, and `chainId` the
   * network that it has to be for. The browser can stop the service worker at any moment, and then this is asked again.
   * It never signs twice. But it does send the same one again, because nobody knows how far it got.
   */
  async function sendDraft(
    place: 'draft' | 'siteDraft',
    id: string,
    chainId: number,
  ): Promise<Later<Outcome>> {
    const { networks, activity } = await here();
    const known = activity.find(({ approval }) => approval === id);
    const sent = known ?? (await signDraft(place, id, chainId));
    const { hash, open: signed } = sent;
    return new Later(async (inTurn) => {
      if (!signed) return { hash, isRefused: sent.status === 'refused' };
      const ask = connections.to(sdk.findNetwork(networks, sent.chainId));
      let isRefused = false;
      try {
        const outcome = await sdk.broadcast(ask, signed.raw, hash);
        if (outcome.status === 'refused') {
          isRefused = true;
          await inTurn(() =>
            update((open) =>
              changePart(open, 'activity', (list) => sdk.markRefused(list, hash, outcome.reason)),
            ),
          );
        }
      } catch {
        // An error here would look as if nothing had been sent. Following it finds out what became of it.
      }
      void tellServer(inTurn, sent).catch(() => undefined);
      return { hash, isRefused };
    });
  }

  const requests: TransferRequests = {
    async getTokens() {
      const { tokens, network } = await here();
      return sdk.listTokens(tokens, network.chainId);
    },
    hideToken: ({ address, isHidden }) =>
      update(async (wallet) => {
        const { chainId } = (await here()).network;
        return changePart(wallet, 'tokens', (tokens) =>
          sdk.hideToken(tokens, chainId, address, isHidden),
        );
      }),
    async lookUpToken({ address }) {
      const { ask, network, tokens } = await here();
      return new Later(async () => {
        const found = await sdk.lookUpToken(ask, address);
        const listed = sdk
          .listTokens(tokens, network.chainId)
          .find((token) => token.address === found.address);
        const token = listed ?? sdk.asUnverified(found);
        const imitates = sdk.imitated(token, network.chainId, network.symbol) ?? null;
        return { ...token, imitates };
      });
    },
    async addToken({ address }) {
      const { ask, network } = await here();
      return new Later(async (inTurn) => {
        const token = await sdk.lookUpToken(ask, address);
        return inTurn(() =>
          update((wallet) =>
            changePart(wallet, 'tokens', (tokens) => sdk.addToken(tokens, network.chainId, token)),
          ),
        );
      });
    },

    // Only the account in use. Asking for all of them would tell the server that they belong together.
    async getBalances() {
      const { ask, account, network, tokens } = await here();
      const shown = sdk.listTokens(tokens, network.chainId).filter(({ isHidden }) => !isHidden);
      return new Later(async () => {
        const addresses = shown.map(({ address }) => address);
        const { native, tokens: amounts } = await sdk.getBalances(ask, account, addresses);
        return {
          native: sdk.formatAmount(native, NATIVE_DECIMALS),
          tokens: shown.map((token, at) => {
            const amount = amounts[at] ?? null;
            const balance = amount === null ? null : sdk.formatAmount(amount, token.decimals);
            return { token, balance };
          }),
        };
      });
    },
    // This does tell the server that these addresses belong together, so it only happens when the user asks.
    async findKiwi3Money({ first, count }) {
      const wallet = await requireOpen();
      const accounts = await core.previewKiwi3Accounts(wallet, first, count);
      const networks = readPart(await core.viewWallet(wallet), 'networks');
      const ask = connections.to(sdk.findNetwork(networks, KIWI3_NETWORK));
      return new Later(async () => {
        const amounts = await sdk.getNativeBalances(
          ask,
          accounts.map(({ address }) => address),
        );
        return amounts.map((amount) => sdk.formatAmount(amount ?? 0n, NATIVE_DECIMALS));
      });
    },

    async prepareTransfer({ to, token: address, amount }) {
      const { ask, account, network, ownAccounts, tokens, activity } = await here();
      const { chainId } = network;
      const token = address === '' ? null : sdk.findToken(tokens, chainId, address);
      const listed = sdk.listTokens(tokens, chainId);
      return new Later(async (inTurn) => {
        const recipient = sdk.checkRecipient(to);
        const wish = { from: account, to, token, amount };
        const nonce = sdk.nextNonce(activity, chainId, account);
        const [prepared, found] = await Promise.all([
          sdk.prepareTransfer(ask, network, wish, nonce),
          sdk.inspectRecipient(ask, recipient),
        ]);
        const known = {
          people: [...ownAccounts, ...sdk.recipientsOf(activity)],
          tokens: listed.map((one) => one.address),
        };
        const cautions = [
          ...sdk.compareRecipient(recipient, known),
          ...found,
          ...cautionsAbout(prepared, token, network),
        ];
        return inTurn(() => review('send', network, listed, prepared, cautions));
      });
    },
    async prepareNftTransfer({ contract, id, name, to, amount }) {
      const { ask, account, network, ownAccounts, tokens, activity } = await here();
      const listed = sdk.listTokens(tokens, network.chainId).map((token) => token.address);
      return new Later(async (inTurn) => {
        const recipient = sdk.checkRecipient(to);
        const collection = await sdk.lookUpCollection(ask, contract);
        const nft = { ...collection, id: sdk.readNftId(id) };
        const wish = { from: account, to, nft, amount };
        const nonce = sdk.nextNonce(activity, network.chainId, account);
        const [priced, found] = await Promise.all([
          sdk.prepareNftTransfer(ask, network, wish, nonce, listed),
          sdk.inspectRecipient(ask, recipient),
        ]);
        const known = {
          people: [...ownAccounts, ...sdk.recipientsOf(activity)],
          tokens: [...listed, collection.contract],
        };
        const cautions: SiteCaution[] = [
          ...sdk.compareRecipient(recipient, known),
          ...found,
          ...(priced.isTried ? [] : [{ kind: 'untried', isDangerous: true } as const]),
          ...aboutWork(priced, network),
          ...aboutFee(priced, network),
        ];
        const names = {
          name: sdk.cleanText(name, sdk.MAX_NFT_NAME),
          collection: sdk.hideWebAddresses(collection.name),
        };
        return inTurn(() => review('send', network, [], priced, cautions, { names }));
      });
    },
    async prepareReplacement({ hash, kind }) {
      if (kind !== 'speed-up' && kind !== 'cancel') {
        throw new ServiceError('bad-request', 'Kiwi did not understand this request.');
      }
      const { ask, network, tokens, activity } = await here();
      const sent = sdk.pendingOn(activity, network.chainId).find((one) => one.hash === hash);
      if (!sent?.open) {
        throw new sdk.TransferError('already-done', 'This is no longer waiting.');
      }
      const old = sdk.unpackTransaction(sent.open.transaction);
      // A permission may be about a token that is not in the list. Kiwi remembers what it was called.
      const shown = [
        ...sdk.listTokens(tokens, network.chainId),
        ...(sent.token ? [sdk.asUnverified(sent.token)] : []),
      ];
      return new Later(async (inTurn) => {
        const prepared = await sdk.prepareReplacement(ask, network, old, kind);
        const cautions = aboutFee(prepared, network);
        // Whoever cancels does so on their own account.
        const wanted = kind === 'speed-up' && sent.site !== undefined ? sent : undefined;
        const more = {
          site: wanted?.site ?? null,
          ...(wanted?.isClaimed && { isClaimed: wanted.isClaimed }),
          ...(sent.item && { names: namesOf(sent.item) }),
          ...(sent.collection && { names: { name: '', collection: sent.collection.name } }),
        };
        return inTurn(() => review(kind, network, shown, prepared, cautions, more));
      });
    },

    async prepareRevoke({ token: address, spender: input }) {
      const { ask, account, network, tokens, activity } = await here();
      const spender = sdk.checkRecipient(input);
      const listed = sdk
        .listTokens(tokens, network.chainId)
        .find((token) => token.address.toLowerCase() === address.toLowerCase());
      return new Later(async (inTurn) => {
        // It may be a token that the user has never added. Then its contract says what it is.
        const token = listed ?? sdk.asUnverified(await sdk.lookUpToken(ask, address));
        const nonce = sdk.nextNonce(activity, network.chainId, account);
        const permission = { from: account, token: token.address, spender };
        const prepared = await sdk.prepareRevoke(ask, network, permission, nonce);
        const cautions = [...aboutWork(prepared, network), ...aboutFee(prepared, network)];
        return inTurn(() => review('revoke', network, [token], prepared, cautions));
      });
    },

    async prepareNftRevoke({ contract, id, operator }) {
      const { ask, account, network, tokens, activity } = await here();
      const listed = sdk.listTokens(tokens, network.chainId).map((token) => token.address);
      return new Later(async (inTurn) => {
        const permission = {
          contract: sdk.checkRecipient(contract),
          id: id === '' ? null : sdk.readNftId(id),
          operator: sdk.checkRecipient(operator),
        };
        const nonce = sdk.nextNonce(activity, network.chainId, account);
        const [priced, called] = await Promise.all([
          sdk.prepareNftRevoke(ask, network, account, permission, nonce, listed),
          sdk.nameCollections(ask, [permission.contract]).catch(() => new Map<Address, string>()),
        ]);
        const cautions: SiteCaution[] = [
          ...(priced.isTried ? [] : [{ kind: 'untried', isDangerous: true } as const]),
          ...aboutWork(priced, network),
          ...aboutFee(priced, network),
        ];
        const collection = sdk.hideWebAddresses(called.get(permission.contract) ?? '');
        const names = { name: '', collection };
        return inTurn(() => review('revoke', network, [], priced, cautions, { names }));
      });
    },

    async approve({ id }) {
      const { network } = await here();
      const sending = await sendDraft('draft', id, network.chainId);
      return new Later(async (inTurn) => (await sending.run(inTurn)).hash);
    },

    async getActivity() {
      const { activity, network } = await here();
      return activity
        .filter(({ chainId }) => chainId === network.chainId)
        .map(({ hash, from, nonce, kind, recipient, token, amount, sentAt, status, ...rest }) => ({
          hash,
          from,
          nonce,
          kind,
          recipient,
          token,
          amount: sdk.formatAmount(BigInt(amount), token?.decimals ?? NATIVE_DECIMALS),
          symbol: token?.symbol ?? network.symbol,
          item: rest.item ?? null,
          collection: rest.collection ?? null,
          sentAt,
          status,
          block: rest.block ?? null,
          fee: rest.fee === undefined ? null : sdk.formatAmount(BigInt(rest.fee), NATIVE_DECIMALS),
          reason: rest.reason ?? null,
          site: rest.site ?? null,
          isClaimed: rest.isClaimed ?? false,
        }));
    },
    async followActivity() {
      const { networks, network, activity } = await here();
      const pending = activity.filter(({ status }) => status === 'pending');
      return new Later(async (inTurn) => {
        const [latest, found] = await Promise.all([
          connections.latestBlock(network),
          // A website may use another network than the wallet, so this looks at all of them. If one cannot be
          // reached, that must not hold up the others.
          Promise.all(
            pending.map(async (sent) => {
              const on = sdk.listNetworks(networks).find((one) => one.chainId === sent.chainId);
              const others = pending.filter(({ chainId }) => chainId === sent.chainId);
              return on
                ? follow(connections.to(on), sent, others).catch(() => undefined)
                : undefined;
            }),
          ),
        ]);
        const changes = found.filter((change) => change !== undefined);
        if (changes.length > 0) {
          await inTurn(() =>
            update((wallet) =>
              changePart(wallet, 'activity', (list) =>
                changes.reduce((changed, change) => change(changed), list),
              ),
            ),
          );
        }
        return latest;
      });
    },
  };
  return { requests, sendDraft };
}

/** What a transaction does. Nobody could say how much of a nameless token it is, so then only its contract is certain. */
function describe(
  transaction: Parameters<typeof sdk.describeTransaction>[0],
  token: sdk.Token | null,
  names: ItemNames = { name: '', collection: '' },
): Pick<sdk.Sent, 'kind' | 'recipient' | 'item' | 'collection'> & { readonly amount: bigint } {
  const { token: address, item, collection, ...described } = sdk.describeTransaction(transaction);
  if (address !== null && !token) return { kind: 'call', recipient: address, amount: 0n };
  if (collection) {
    return { ...described, collection: { contract: collection, name: names.collection } };
  }
  if (!item) return described;
  const { contract, id, amount } = item;
  const sent = { contract, id: id.toString(), amount: amount.toString(), ...namesOf(names) };
  return { ...described, item: sent };
}

const namesOf = ({ name, collection }: ItemNames): ItemNames => ({ name, collection });

type Change = (activity: sdk.Activity) => sdk.Activity;

/** Finds out what became of a transaction, and sends it again if the network has lost it. */
async function follow(
  ask: sdk.Ask,
  sent: sdk.Sent,
  pending: readonly sdk.Sent[],
): Promise<Change | undefined> {
  const progress = await sdk.checkProgress(ask, sent);
  if (progress.status === 'waiting') return undefined;
  if (progress.status !== 'missing') return (activity) => sdk.settle(activity, sent.hash, progress);

  // The newest comes first. Older ones with the same number have been outbid, so the network forgot them.
  const newest = pending.find(({ from, nonce }) => from === sent.from && nonce === sent.nonce);
  if (newest !== sent || !sent.open) return undefined;
  const outcome = await sdk.broadcast(ask, sent.open.raw, sent.hash);
  return outcome.status === 'refused'
    ? (activity) => sdk.markRefused(activity, sent.hash, outcome.reason)
    : undefined;
}

function cautionsAbout(
  prepared: sdk.Prepared,
  token: sdk.TokenView | null,
  network: sdk.Network,
): sdk.Caution[] {
  const { transaction, fee, received } = prepared;
  const { amount } = sdk.describeTransaction(transaction);
  const cautions = [...(token ? aboutToken(token, network) : []), ...aboutWork(prepared, network)];
  if (received !== null && received < amount) {
    const decimals = token?.decimals ?? NATIVE_DECIMALS;
    cautions.push({
      kind: 'less',
      isDangerous: false,
      received: sdk.formatAmount(received, decimals),
    });
  }
  const unusual = aboutFee(prepared, network);
  if (unusual.length > 0) return [...cautions, ...unusual];
  if (!token && fee > amount) cautions.push({ kind: 'high-fee', isDangerous: false });
  return cautions;
}

export const plainToken = ({ address, symbol, name, decimals }: sdk.Token): sdk.Token => ({
  address,
  symbol,
  name,
  decimals,
});
