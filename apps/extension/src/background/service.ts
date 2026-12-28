import * as core from '@kiwi-wallet/wallet-core';

import type { Answer, ErrorCode, Fields, RequestName, WalletState } from '../protocol.ts';
import type { Session, WalletStorage } from './storage.ts';

/** A request that cannot be done now, although it is well formed. */
export class ServiceError extends Error {
  override readonly name = 'ServiceError';
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export type WalletService = {
  [N in RequestName]: (fields: Fields<N>) => Promise<Answer<N>>;
} & {
  /** Runs when the alarm goes off. */
  lockIfDue(): Promise<void>;
};

const MINUTE = 60_000;
/** Clocks are corrected by a little all the time. */
const CLOCK_CORRECTION = MINUTE;

/**
 * Carries out what the pages ask for. The browser can stop the service worker at any moment, so nothing is
 * remembered here: every request reads the storage, and writes it once.
 */
export function createWalletService(
  storage: WalletStorage,
  now: () => number = Date.now,
): WalletService {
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

  return {
    async getState(): Promise<WalletState> {
      const vault = await storage.loadVault();
      if (vault === undefined) return { status: 'empty' };
      const session = await activeSession();
      if (!session) return { status: 'locked' };
      try {
        const view = await core.viewWallet({ vault, sessionKey: session.sessionKey });
        return { status: 'unlocked', ...view };
      } catch {
        // The key is for an older vault, so the browser stopped in the middle of a password change.
        await storage.clearSession();
        return { status: 'locked' };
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
      return open(await core.unlockWallet(backup, password));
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

    confirmBackup: ({ answers }) => update((wallet) => core.confirmBackup(wallet, answers)),
    getBackupFile: async () => (await requireOpen()).vault,
    setAutoLock: ({ minutes }) => update((wallet) => core.setAutoLock(wallet, minutes)),

    // These need the password even while the wallet is open.
    revealPhrase: async ({ password }) => core.revealPhrase((await requireOpen()).vault, password),
    revealPrivateKey: async ({ address, password }) =>
      core.revealPrivateKey((await requireOpen()).vault, password, address),
    changePassword: ({ currentPassword, newPassword }) =>
      update(({ vault }) => core.changeWalletPassword(vault, currentPassword, newPassword)),
  };
}
