import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

import type {
  ApprovalsView,
  PaymentsView,
  PaymentView,
  PortfolioView,
  RequestName,
  ServicesView,
} from '../protocol.ts';
import { type Handlers, type InTurn, Later, ServiceError } from './requests.ts';
import { changePart, readPart } from './settings.ts';
import { syncing } from './sync.ts';

type ServiceRequests = Pick<
  Handlers,
  | 'connectAccount'
  | 'connectServices'
  | 'disconnectAccount'
  | 'disconnectServices'
  | 'endElsewhere'
  | 'findListedTokens'
  | 'getApprovals'
  | 'getNotifications'
  | 'getOtherDevices'
  | 'getPayments'
  | 'getPortfolio'
  | 'getPrices'
  | 'setNotifications'
  | 'startSync'
  | 'stopSync'
  | 'syncNow'
>;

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

const NATIVE_DECIMALS = 18;
/** A session that is about to end is not worth starting something with. */
const SOON = 60_000;

/** After these, the other devices of the user have something to learn. */
const CHANGES_SHARED: ReadonlySet<RequestName> = new Set<RequestName>([
  'addAccount',
  'addKiwi3Accounts',
  'addNetwork',
  'addToken',
  'hideToken',
  'removeNetwork',
  'renameAccount',
  'setServer',
]);

/** After these, a website or an app may be connected in another way than before. */
const CHANGES_CONNECTIONS: ReadonlySet<RequestName> = new Set<RequestName>([
  'acceptSiteRequest',
  'disconnectAllSites',
  'disconnectSite',
  'setLinkedAppAccount',
  'setSiteAccount',
  'unlinkApp',
]);

const isSignedOut = (error: unknown) =>
  error instanceof sdk.ServicesError && error.code === 'services-signed-out';

const isTaken = () => new ServiceError('bad-request', 'Disconnect the other server first.');

const notConnected = () =>
  new sdk.ServicesError('services-signed-out', 'This account is not connected any more.');

/** Everything that screens may know about the optional server. */
export function viewServices(view: core.WalletView): ServicesView | null {
  const { server, sessions } = readPart(view, 'services');
  if (server === null) return null;
  const sync = readPart(view, 'sync');
  return {
    // Only the name. checkServicesAddress refuses everything else, but this is what ends up on a screen.
    host: new URL(server).host,
    isConnected: sessions[view.selected] !== undefined,
    accounts: Object.keys(sessions).length,
    syncedAt: sync?.syncedAt ?? null,
  };
}

/**
 * Everything that needs the optional server. Without one, none of this is ever asked, and the rest of the wallet
 * works the same. No answer from there can change what gets signed.
 */
export function serviceRequests(needs: Needs) {
  const { openServices, now, requireOpen, update } = needs;
  const sync = syncing(needs);

  async function here() {
    const view = await core.viewWallet(await requireOpen());
    const networks = readPart(view, 'networks');
    return {
      account: view.selected,
      ownAccounts: view.accounts.map(({ address }) => address),
      networks,
      network: sdk.findNetwork(networks, networks.selected),
      activity: readPart(view, 'activity'),
      ...readPart(view, 'services'),
    };
  }

  async function requireServer(): Promise<string> {
    const { server } = await here();
    if (server === null) throw new ServiceError('bad-request', 'There is no server for this.');
    return server;
  }

  /**
   * Proves to the server whose account it is. The wallet writes the text that it signs by itself, for the server that
   * the user has typed. Nothing can be spent with this signature.
   */
  async function signIn(server: string, account: string): Promise<sdk.ServicesSession> {
    const services = openServices(server);
    const challenge = await services.challenge();
    // The wallet may have been locked while the server was thinking.
    const wallet = await requireOpen();
    const address = sdk.checkRecipient(account);
    const text = sdk.signInText(server, address, 'account', challenge);
    const signature = await core.signMessage(wallet, address, new TextEncoder().encode(text));
    return services.signIn(address, 'account', challenge, signature);
  }

  const changeSessions = (
    server: string,
    change: (sessions: sdk.ServicesSettings['sessions']) => sdk.ServicesSettings['sessions'],
  ) =>
    update((wallet) =>
      changePart(wallet, 'services', (services) =>
        // The user may have disconnected this server in the meantime.
        services.server === server ? { server, sessions: change(services.sessions) } : services,
      ),
    );
  const remember = (server: string, account: string, session: sdk.ServicesSession) =>
    changeSessions(server, (sessions) => ({ ...sessions, [account]: session }));
  const forget = (server: string, account: string) =>
    changeSessions(server, (sessions) =>
      Object.fromEntries(Object.entries(sessions).filter(([address]) => address !== account)),
    );

  /**
   * Asks something about the account in use. If the time of its session is over, it signs in again by itself. If the
   * server has ended the session early, somebody wanted that, for example on another device, so it stays that way.
   * With `who`, nobody gets asked if the user has chosen another account in the meantime.
   */
  async function asAccount<T>(
    inTurn: InTurn,
    ask: (services: sdk.Services, session: sdk.ServicesSession) => Promise<T>,
    who?: string,
  ): Promise<T> {
    const { server, sessions, account } = await here();
    let session = sessions[account];
    if (server === null || !session || (who ?? account) !== account) throw notConnected();
    if (session.expiresAt - now() < SOON) {
      const next = await signIn(server, account);
      await inTurn(() => remember(server, account, next));
      session = next;
    }
    try {
      return await ask(openServices(server), session);
    } catch (error) {
      if (!isSignedOut(error)) throw error;
      await inTurn(() => forget(server, account));
      throw notConnected();
    }
  }

  const requests: ServiceRequests = {
    async connectServices({ server: input }) {
      const { account, server: existing } = await here();
      if (existing !== null) throw isTaken();
      return new Later(async (inTurn) => {
        const server = sdk.checkServicesAddress(input);
        // Says whether this is a server of Kiwi at all, before anything is signed for it.
        await openServices(server).networks();
        const session = await signIn(server, account);
        return inTurn(() =>
          update((wallet) =>
            changePart(wallet, 'services', (services) => {
              // Another window may have been faster.
              if (services.server !== null) throw isTaken();
              return { server, sessions: { [account]: session } };
            }),
          ),
        );
      });
    },
    async connectAccount() {
      const { account } = await here();
      const server = await requireServer();
      return new Later(async (inTurn) => {
        const session = await signIn(server, account);
        return inTurn(() => remember(server, account, session));
      });
    },

    // What is on the server goes first. If that fails, the user hears about it and can try again.
    async disconnectAccount() {
      const { account } = await here();
      const server = await requireServer();
      return new Later(async (inTurn) => {
        await asAccount(inTurn, (services, session) => services.leave(session)).catch(
          (error: unknown) => {
            if (!isSignedOut(error)) throw error;
          },
        );
        return inTurn(() => forget(server, account));
      });
    },
    async disconnectServices({ isForced }) {
      const { sessions } = await here();
      const server = await requireServer();
      return new Later(async (inTurn) => {
        const services = openServices(server);
        // The server deletes what belongs to a session that has ended by itself, once nobody has asked for it
        // for 90 days.
        const leaving = Object.values(sessions).map((session) =>
          services.leave(session).catch((error: unknown) => {
            if (!isForced && !isSignedOut(error)) throw error;
          }),
        );
        await Promise.all(leaving);
        await sync.stop(inTurn, server, true).catch((error: unknown) => {
          if (!isForced) throw error;
        });
        return inTurn(() =>
          update(async (wallet) =>
            changePart(
              await changePart(wallet, 'sync', () => null),
              'services',
              () => sdk.DEFAULT_SERVICES,
            ),
          ),
        );
      });
    },

    async startSync() {
      const server = await requireServer();
      return new Later(async (inTurn) => {
        await sync.start(inTurn, server);
        return null;
      });
    },
    async stopSync({ isEverywhere }) {
      const server = await requireServer();
      return new Later((inTurn) => sync.stop(inTurn, server, isEverywhere));
    },
    async syncNow() {
      await requireOpen();
      return new Later(async (inTurn) => {
        await sync.run(inTurn);
        return null;
      });
    },
    async getOtherDevices() {
      await requireOpen();
      return new Later((inTurn) => sync.run(inTurn));
    },
    async endElsewhere(ending) {
      await requireOpen();
      return new Later((inTurn) => sync.run(inTurn, [ending]));
    },

    // The same question for everybody, so it says nothing about what the user owns.
    async getPrices() {
      const { network } = await here();
      const server = await requireServer();
      return new Later(async () => {
        const prices = await openServices(server).prices();
        const start = sdk.priceKey(network.chainId, null);
        return Object.fromEntries(
          Object.entries(prices).flatMap(([key, usd]) =>
            key.startsWith(start) ? [[key.slice(start.length), usd]] : [],
          ),
        );
      });
    },
    async findListedTokens({ text }) {
      const { network } = await here();
      const server = await requireServer();
      return new Later(async () => {
        const found = await openServices(server).findTokens(network.chainId, text);
        return found.map((token) => ({
          ...token,
          isHidden: false,
          imitates: sdk.imitated(token, network.chainId, network.symbol) ?? null,
        }));
      });
    },

    async getPayments({ before }) {
      const { account, ownAccounts, network, activity } = await here();
      const people = [...ownAccounts, ...sdk.recipientsOf(activity)];
      return new Later(async (inTurn): Promise<PaymentsView> => {
        // A server for other networks would otherwise look as if nobody had ever paid.
        const [page, networks] = await asAccount(inTurn, (services, session) =>
          Promise.all([
            services.payments(session, network.chainId, before === '' ? undefined : before),
            services.networks(),
          ]),
        );
        const status = networks.find(({ chainId }) => chainId === network.chainId);
        const completeSince = status?.completeSince ?? null;
        return {
          next: page.next,
          since: completeSince === null ? null : Math.max(page.since, completeSince),
          payments: page.payments.map((payment) => viewPayment(payment, account, people, network)),
        };
      });
    },
    async getPortfolio() {
      const { networks } = await here();
      return new Later(async (inTurn): Promise<PortfolioView> => {
        const { holdings, ...rest } = await asAccount(inTurn, (services, session) =>
          services.portfolio(session),
        );
        return {
          ...rest,
          holdings: holdings.flatMap(({ chainId, decimals, amount, ...holding }) => {
            const network = sdk.listNetworks(networks).find((one) => one.chainId === chainId);
            if (!network) return [];
            const { name, isTest } = network;
            const formatted = sdk.formatAmount(BigInt(amount), decimals);
            return [{ ...holding, chainId, network: name, isTest, amount: formatted }];
          }),
        };
      });
    },
    async getApprovals() {
      const { networks } = await here();
      return new Later(async (inTurn): Promise<ApprovalsView> => {
        const { approvals, ...rest } = await asAccount(inTurn, (services, session) =>
          services.approvals(session),
        );
        return {
          ...rest,
          approvals: approvals.flatMap(({ chainId, amount, token, ...approval }) => {
            const network = sdk.listNetworks(networks).find((one) => one.chainId === chainId);
            if (!network) return [];
            const formatted = sdk.formatAmount(BigInt(amount), token.decimals);
            const view = { ...token, isHidden: false };
            return [
              { ...approval, chainId, network: network.name, token: view, amount: formatted },
            ];
          }),
        };
      });
    },

    getNotifications: () =>
      Promise.resolve(
        new Later((inTurn) =>
          asAccount(inTurn, (services, session) => services.notifications(session)),
        ),
      ),
    setNotifications: (choice) =>
      Promise.resolve(
        new Later((inTurn) =>
          asAccount(inTurn, (services, session) => services.setNotifications(session, choice)),
        ),
      ),
  };

  return {
    requests,
    asAccount,
    /**
     * Lets the server watch a transaction that was just sent. The wallet does not need that, so a problem here is
     * nobody's business. If the user has chosen another account in the meantime, the server must not hear about it from
     * that one: it would learn that both belong together.
     */
    async follow(inTurn: InTurn, { from, chainId, hash }: sdk.Sent): Promise<void> {
      const { server, sessions, account } = await here();
      if (server === null || !sessions[account] || account !== from) return;
      await asAccount(inTurn, (services, session) => services.follow(session, chainId, hash));
    },
    /** Tells the other devices about a change. Nobody waits for that, and the next time makes up for a problem. */
    async afterwards(name: RequestName, inTurn: InTurn): Promise<void> {
      if (CHANGES_SHARED.has(name)) await sync.run(inTurn);
      if (CHANGES_CONNECTIONS.has(name)) await sync.tell(inTurn);
    },
    /** How to hear about news for the account in use. Nothing while the wallet is locked or not connected. */
    async news(): Promise<NewsSource | null> {
      try {
        const { server, sessions, account } = await here();
        const session = sessions[account];
        if (server === null || !session || session.expiresAt - now() < SOON) return null;
        return {
          key: `${server} ${session.token}`,
          listen: (onNews, onEnd) => openServices(server).listen(session, onNews, onEnd),
        };
      } catch {
        return null;
      }
    },
  };
}

export interface NewsSource {
  /** Changes when there is something else to listen to. */
  readonly key: string;
  readonly listen: (onNews: (news: sdk.News) => void, onEnd: () => void) => () => void;
}

function viewPayment(
  { token, amount, sender, recipient, hash, block, time }: sdk.Payment,
  account: string,
  people: Parameters<typeof sdk.compareRecipient>[1]['people'],
  network: sdk.Network,
): PaymentView {
  const isIncoming = sender !== account;
  const other = isIncoming ? sender : recipient;
  // Scammers send a little from an address that looks like one the user knows, and wait for somebody to copy it.
  const lookalike =
    other === null
      ? undefined
      : sdk
          .compareRecipient(other, { people, tokens: [] })
          .find((caution) => caution.kind === 'lookalike');
  return {
    hash,
    block,
    time,
    isIncoming,
    other,
    imitates: lookalike?.of ?? null,
    token: token && { ...token, isHidden: false },
    tokenImitates: token && (sdk.imitated(token, network.chainId, network.symbol) ?? null),
    amount: sdk.formatAmount(BigInt(amount), token?.decimals ?? NATIVE_DECIMALS),
    symbol: token?.symbol ?? network.symbol,
  };
}
