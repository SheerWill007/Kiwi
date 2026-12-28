import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

import type { Review } from '../protocol.ts';
import { type Handlers, Later, ServiceError } from './requests.ts';
import { changePart, readPart } from './settings.ts';
import type { Draft, WalletStorage } from './storage.ts';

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
  | 'prepareReplacement'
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
}

/** Fees change. After this time, a transaction has to be prepared again. */
const DRAFT_LIFETIME = 5 * 60_000;
const NATIVE_DECIMALS = 18;
/** The only network that Kiwi 3.0 made accounts for. */
const KIWI3_NETWORK = 1;

/** Balances, tokens, and everything on the way from a wish to a confirmed transaction. */
export function transferRequests(needs: Needs): TransferRequests {
  const { storage, connections, now, requireOpen, update } = needs;

  /** The account and the network in use, and what Kiwi knows about them. */
  async function here() {
    const view = await core.viewWallet(await requireOpen());
    const networks = readPart(view, 'networks');
    const network = sdk.findNetwork(networks, networks.selected);
    return {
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
    kind: Draft['kind'],
    // From before the servers were asked. The user may have switched to another network since.
    { network, tokens }: Pick<Awaited<ReturnType<typeof here>>, 'network' | 'tokens'>,
    { transaction, fee, highestFee }: sdk.Prepared,
    cautions: readonly sdk.Caution[],
  ): Promise<Review> {
    // The wallet may have been locked since.
    await requireOpen();
    const { recipient, token: address, amount } = sdk.describeTransfer(transaction);
    const token = address === null ? null : sdk.findToken(tokens, transaction.chainId, address);
    const id = crypto.randomUUID();
    const packed = sdk.packTransaction(transaction);
    await storage.saveDraft({ id, kind, transaction: packed, createdAt: now() });
    return {
      id,
      kind,
      chainId: transaction.chainId,
      from: transaction.from,
      recipient,
      token,
      amount: sdk.formatAmount(amount, token?.decimals ?? NATIVE_DECIMALS),
      symbol: token?.symbol ?? network.symbol,
      fee: sdk.formatAmount(fee, NATIVE_DECIMALS),
      highestFee: sdk.formatAmount(highestFee, NATIVE_DECIMALS),
      cautions,
    };
  }

  return {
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
        const token = listed ?? { ...found, isVerified: false, isHidden: false };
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
      const place = await here();
      const { ask, account, network, ownAccounts, tokens, activity } = place;
      const { chainId } = network;
      const token = address === '' ? null : sdk.findToken(tokens, chainId, address);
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
          tokens: sdk.listTokens(tokens, chainId).map((one) => one.address),
        };
        const cautions = [
          ...sdk.compareRecipient(recipient, known),
          ...found,
          ...cautionsAbout(prepared, token, network),
        ];
        return inTurn(() => review('send', place, prepared, cautions));
      });
    },
    async prepareReplacement({ hash, kind }) {
      if (kind !== 'speed-up' && kind !== 'cancel') {
        throw new ServiceError('bad-request', 'Kiwi did not understand this request.');
      }
      const place = await here();
      const { ask, network, activity } = place;
      const sent = sdk.pendingOn(activity, network.chainId).find((one) => one.hash === hash);
      if (!sent?.open) {
        throw new sdk.TransferError('already-done', 'This is no longer waiting.');
      }
      const old = sdk.unpackTransaction(sent.open.transaction);
      return new Later(async (inTurn) => {
        const prepared = await sdk.prepareReplacement(ask, network, old, kind);
        const cautions = isUnusual(prepared, network) ? [UNUSUAL_FEE] : [];
        return inTurn(() => review(kind, place, prepared, cautions));
      });
    },

    async approve({ id }) {
      const wallet = await requireOpen();
      const { ask, network, tokens, activity } = await here();
      // The answer got lost, because the browser can stop the service worker at any moment. Nothing happens twice.
      const known = activity.find(({ approval }) => approval === id);
      if (known) return new Later(() => Promise.resolve(known.hash));

      const draft = await storage.loadDraft();
      const isUsable = draft?.id === id && now() - draft.createdAt < DRAFT_LIFETIME;
      // Whatever happens next, nobody can approve this a second time.
      await storage.clearDraft();
      if (!isUsable) {
        throw new ServiceError('expired', 'This is out of date. Please start again.');
      }
      const transaction = sdk.unpackTransaction(draft.transaction);
      // wallet-core refuses one that is for another network, or from an account that is not in the wallet.
      const { raw, hash } = await core.signTransaction(wallet, transaction, network.chainId);
      const { recipient, token, amount } = sdk.describeTransfer(transaction);
      const isNothing = recipient === transaction.from && amount === 0n && token === null;
      const sent: sdk.Sent = {
        hash,
        chainId: transaction.chainId,
        from: transaction.from,
        nonce: transaction.nonce,
        kind: isNothing ? 'cancel' : 'send',
        recipient,
        token: token === null ? null : plainToken(sdk.findToken(tokens, network.chainId, token)),
        amount: amount.toString(),
        sentAt: now(),
        approval: id,
        status: 'pending',
        open: { raw, transaction: draft.transaction },
      };
      // Before it is sent. If the browser stops now, Kiwi still knows about it and can find out more later.
      await update((open) =>
        changePart(open, 'activity', (activity) => sdk.addSent(activity, sent)),
      );
      return new Later(async (inTurn) => {
        try {
          const outcome = await sdk.broadcast(ask, raw, hash);
          if (outcome.status === 'refused') {
            await inTurn(() =>
              update((open) =>
                changePart(open, 'activity', (list) => sdk.markRefused(list, hash, outcome.reason)),
              ),
            );
          }
        } catch {
          // An error here would look as if nothing had been sent. Following it finds out what became of it.
        }
        return hash;
      });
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
          sentAt,
          status,
          block: rest.block ?? null,
          fee: rest.fee === undefined ? null : sdk.formatAmount(BigInt(rest.fee), NATIVE_DECIMALS),
          reason: rest.reason ?? null,
        }));
    },
    async followActivity() {
      const { ask, network, activity } = await here();
      const pending = sdk.pendingOn(activity, network.chainId);
      return new Later(async (inTurn) => {
        const [latest, found] = await Promise.all([
          connections.latestBlock(network),
          Promise.all(pending.map((sent) => follow(ask, sent, pending))),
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
}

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

const UNUSUAL_FEE: sdk.Caution = { kind: 'unusual-fee', isDangerous: true };

const isUnusual = ({ fee }: sdk.Prepared, { highFee }: sdk.Network): boolean =>
  highFee !== undefined && fee > sdk.parseAmount(highFee, NATIVE_DECIMALS);

function cautionsAbout(
  prepared: sdk.Prepared,
  token: sdk.TokenView | null,
  network: sdk.Network,
): sdk.Caution[] {
  const { transaction, fee, received } = prepared;
  const { chainId, symbol } = network;
  const { amount } = sdk.describeTransfer(transaction);
  const cautions: sdk.Caution[] = [];
  if (token && !token.isVerified) {
    const of = sdk.imitated(token, chainId, symbol);
    cautions.push(
      of === undefined
        ? { kind: 'unverified', isDangerous: false }
        : { kind: 'imitation', isDangerous: true, of },
    );
  }
  if (received !== null && received < amount) {
    const decimals = token?.decimals ?? NATIVE_DECIMALS;
    cautions.push({
      kind: 'less',
      isDangerous: false,
      received: sdk.formatAmount(received, decimals),
    });
  }
  if (isUnusual(prepared, network)) cautions.push(UNUSUAL_FEE);
  else if (!token && fee > amount) cautions.push({ kind: 'high-fee', isDangerous: false });
  return cautions;
}

const plainToken = ({ address, symbol, name, decimals }: sdk.Token): sdk.Token => ({
  address,
  symbol,
  name,
  decimals,
});
