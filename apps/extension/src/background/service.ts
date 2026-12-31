import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

import type { SiteMessage, SiteReply } from '../page/wire.ts';
import type { RequestName, WalletState } from '../protocol.ts';
import { linkedApps, type WalletConnectWay } from './linked-apps.ts';
import { NO_APPS } from './linked-settings.ts';
import { nftRequests } from './nfts.ts';
import { questions } from './questions.ts';
import { type Handlers, type InTurn, Later, ServiceError } from './requests.ts';
import { changePart, readPart } from './settings.ts';
import { type NewsSource, serviceRequests, viewServices } from './services.ts';
import type { SitePage } from './site-memory.ts';
import type { SiteWindows } from './site-windows.ts';
import { siteRequests } from './sites.ts';
import type { Session, WalletStorage } from './storage.ts';
import { transferRequests } from './transfers.ts';

export type WalletService = Handlers & {
  /** Runs when the alarm goes off. */
  lockIfDue(): Promise<void>;
  /** Runs after a request has done its work. Nobody waits for this. */
  afterwards(name: RequestName, inTurn: InTurn): Promise<void>;
  /** How to hear about news for the account in use. `null` while there is nothing to listen to. */
  news(): Promise<NewsSource | null>;
  /** Answers a website, or keeps its request until the user has decided. */
  answerSite(page: SitePage, message: SiteMessage): Promise<SiteReply | Later<SiteReply>>;
  /** Runs when something may have changed for websites and apps. */
  refreshSites(): Promise<void>;
  /** Runs when a window was closed. */
  windowClosed(window: number): Promise<void>;
};

interface Parts {
  readonly storage: WalletStorage;
  readonly connections: sdk.Connections;
  readonly windows: SiteWindows;
  /** The same for everything that changes the wallet. */
  readonly inTurn: InTurn;
  readonly now?: () => number;
  readonly openServices?: (server: string) => sdk.Services;
  /** `null` if this copy of Kiwi was built without an ID for WalletConnect. */
  readonly walletConnect?: WalletConnectWay | null;
  /** What to call this device on the user's others. */
  readonly nameDevice?: () => Promise<string>;
}

const MINUTE = 60_000;
/** Clocks are corrected by a little all the time. */
const CLOCK_CORRECTION = MINUTE;

/**
 * Carries out what the pages ask for. The browser can stop the service worker at any moment, so nothing is
 * remembered here: every request reads the storage, and writes it once.
 */
export function createWalletService({
  storage,
  connections,
  windows,
  inTurn,
  now = Date.now,
  openServices = (server) => new sdk.Services(server),
  walletConnect = null,
  nameDevice = () => Promise.resolve('Another browser'),
}: Parts): WalletService {
  /**
   * The session, unless its time is up. Computers sleep through alarms, so this does not rely on one. If more
   * time is left than there ever was, somebody set the clock back, and the session ends as well.
   */
  async function activeSession(): Promise<Session | undefined> {
    const session = await storage.loadSession();
    if (!session) return undefined;
    const left = session.lockAt - now();
    if (left > 0 && left <= session.autoLockMinutes * MINUTE + CLOCK_CORRECTION) return session;
    await storage.clearSession();
    return undefined;
  }

  async function requireVault(): Promise<string> {
    const vault = await storage.loadVault();
    if (vault === undefined) throw new ServiceError('no-wallet', 'There is no wallet here.');
    return vault;
  }

  async function requireOpen(): Promise<core.OpenWallet> {
    const vault = await requireVault();
    const session = await activeSession();
    if (!session) throw new ServiceError('locked', 'The wallet is locked.');
    return { vault, sessionKey: session.sessionKey };
  }

  /** A wallet can only be erased on purpose, never replaced by a new one. */
  async function requireEmpty(): Promise<void> {
    if ((await storage.loadVault()) !== undefined) {
      throw new ServiceError('wallet-exists', 'There is already a wallet here.');
    }
  }

  async function startSession(sessionKey: string, autoLockMinutes: number): Promise<void> {
    const lockAt = now() + autoLockMinutes * MINUTE;
    await storage.saveSession({ sessionKey, autoLockMinutes, lockAt });
  }

  /** The vault first. If the browser stops here, the wallet is saved and merely locked. */
  async function open(wallet: core.OpenWallet): Promise<null> {
    const { autoLockMinutes } = await core.viewWallet(wallet);
    await storage.saveVault(wallet.vault);
    await startSession(wallet.sessionKey, autoLockMinutes);
    return null;
  }

  async function update(
    change: (wallet: core.OpenWallet) => Promise<core.OpenWallet>,
  ): Promise<null> {
    return open(await change(await requireOpen()));
  }

  async function lock(): Promise<null> {
    await storage.clearSession();
    return null;
  }

  async function openNetworks(): Promise<sdk.NetworkSettings> {
    return readPart(await core.viewWallet(await requireOpen()), 'networks');
  }

  const updateNetworks = (change: (networks: sdk.NetworkSettings) => sdk.NetworkSettings) =>
    update((wallet) => changePart(wallet, 'networks', change));

  const services = serviceRequests({ openServices, now, requireOpen, update, nameDevice });
  const { asAccount } = services;
  const transfers = transferRequests({
    storage,
    connections,
    now,
    requireOpen,
    update,
    follow: (inTurn, sent) => services.follow(inTurn, sent),
  });
  const { sendDraft } = transfers;
  const needs = { storage, connections, windows, inTurn, now, requireOpen, update, sendDraft };
  const queue = questions(needs, (asker) =>
    'topic' in asker ? linked.sourceOf(asker) : sites.sourceOf(asker),
  );
  const sites = siteRequests(needs, queue);
  const linked = linkedApps(needs, walletConnect, queue);

  return {
    async getState(): Promise<WalletState> {
      const canLink = walletConnect !== null;
      const common = { waiting: await queue.waiting(), canLink };
      const vault = await storage.loadVault();
      if (vault === undefined) return { status: 'empty', ...common };
      const session = await activeSession();
      if (!session) return { status: 'locked', ...common };
      try {
        const view = await core.viewWallet({ vault, sessionKey: session.sessionKey });
        const { accounts, selected, hasPhrase, backedUp, autoLockMinutes } = view;
        const networks = readPart(view, 'networks');
        return {
          status: 'unlocked',
          ...common,
          accounts,
          selected,
          hasPhrase,
          backedUp,
          autoLockMinutes,
          network: networks.selected,
          networks: sdk.listNetworks(networks),
          services: viewServices(view),
        };
      } catch {
        // The key is for an older vault, so the browser stopped in the middle of a password change.
        await storage.clearSession();
        return { status: 'locked', ...common };
      }
    },

    async touch() {
      const session = await activeSession();
      if (session) await startSession(session.sessionKey, session.autoLockMinutes);
      return null;
    },

    async createWallet({ password }) {
      await requireEmpty();
      const { wallet, words } = await core.createWallet(password);
      await open(wallet);
      return words;
    },
    async importPhrase({ phrase, password }) {
      await requireEmpty();
      return open(await core.importPhrase(password, phrase));
    },
    async importPrivateKey({ privateKey, password }) {
      await requireEmpty();
      return open(await core.importPrivateKey(password, privateKey));
    },
    async restoreBackup({ backup, password }) {
      await requireEmpty();
      const wallet = await core.unlockWallet(backup, password);
      // The device that has made this backup may still be in use. Two devices would answer every question of an app, and
      // would write over each other's list of connections.
      const alone = await changePart(wallet, 'linked', () => NO_APPS);
      return open(
        await changePart(alone, 'sync', (sync) => sync && { ...sync, device: '', told: '' }),
      );
    },

    async unlock({ password }) {
      const wallet = await core.unlockWallet(await requireVault(), password);
      const { autoLockMinutes } = await core.viewWallet(wallet);
      await startSession(wallet.sessionKey, autoLockMinutes);
      return null;
    },
    lock,
    async lockIfDue() {
      const session = await activeSession();
      // Activity moved the time since this alarm was set.
      if (session) await storage.saveSession(session);
    },
    async eraseWallet() {
      await lock();
      await storage.eraseVault();
      return null;
    },

    addAccount: () => update(core.addAccount),
    addImportedAccount: ({ privateKey }) =>
      update((wallet) => core.addImportedAccount(wallet, privateKey)),
    previewKiwi3Accounts: async ({ first, count }) =>
      core.previewKiwi3Accounts(await requireOpen(), first, count),
    addKiwi3Accounts: ({ numbers }) => update((wallet) => core.addKiwi3Accounts(wallet, numbers)),
    renameAccount: ({ address, name }) =>
      update((wallet) => core.renameAccount(wallet, address, name)),
    selectAccount: ({ address }) => update((wallet) => core.selectAccount(wallet, address)),

    confirmBackup: ({ answers }) => update((wallet) => core.confirmBackup(wallet, answers)),
    getBackupFile: async () => (await requireOpen()).vault,
    setAutoLock: ({ minutes }) => update((wallet) => core.setAutoLock(wallet, minutes)),

    selectNetwork: ({ chainId }) =>
      updateNetworks((networks) => sdk.selectNetwork(networks, chainId)),
    addNetwork: (network) => updateNetworks((networks) => sdk.addNetwork(networks, network)),
    removeNetwork: ({ chainId }) =>
      updateNetworks((networks) => sdk.removeNetwork(networks, chainId)),
    setServer: ({ chainId, server }) =>
      updateNetworks((networks) => sdk.setServer(networks, chainId, server)),
    resetServer: ({ chainId }) => updateNetworks((networks) => sdk.resetServer(networks, chainId)),

    // Nothing is asked while the wallet is locked, not even which block is the latest.
    async getLatestBlock() {
      const networks = await openNetworks();
      const network = sdk.findNetwork(networks, networks.selected);
      return new Later(() => connections.latestBlock(network));
    },
    async identifyServer({ server }) {
      await requireOpen();
      return new Later(() => connections.identify(server));
    },
    async inspectServer({ chainId, server }) {
      const network = sdk.findNetwork(await openNetworks(), chainId);
      if (!network.servers.includes(server)) {
        throw new ServiceError('bad-request', 'This network does not use this server.');
      }
      return new Later(() => connections.inspect(server, chainId));
    },
    async getTransferFee({ chainId }) {
      const network = sdk.findNetwork(await openNetworks(), chainId);
      return new Later(() => sdk.transferFee(connections, network));
    },

    ...transfers.requests,
    ...services.requests,
    ...nftRequests({ connections, requireOpen, update, asAccount }),
    ...queue.requests,
    ...sites.requests,
    ...linked.requests,
    afterwards: (name, inTurn) => services.afterwards(name, inTurn),
    news: () => services.news(),
    answerSite: (page, message) => sites.answerSite(page, message),
    async refreshSites() {
      // Answers that got stuck, because the browser stopped the service worker at that very moment.
      void queue.deliverAll();
      await inTurn(async () => {
        const here = await queue.lookIfOpen();
        if (here) await queue.settle(here);
      });
      await Promise.all([sites.refreshSites(), linked.refresh()]);
    },
    windowClosed: (window) => queue.windowClosed(window),

    // These need the password even while the wallet is open.
    revealPhrase: async ({ password }) => core.revealPhrase((await requireOpen()).vault, password),
    revealPrivateKey: async ({ address, password }) =>
      core.revealPrivateKey((await requireOpen()).vault, password, address),
    changePassword: ({ currentPassword, newPassword }) =>
      update(({ vault }) => core.changeWalletPassword(vault, currentPassword, newPassword)),
  };
}
