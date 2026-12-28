/** An unlocked wallet, and when it locks itself. Chrome keeps this in memory and never writes it to disk. */
export interface Session {
  readonly sessionKey: string;
  readonly autoLockMinutes: number;
  /** Milliseconds since 1970. */
  readonly lockAt: number;
}

/** The parts of the browser that the wallet service needs. Tests use one that lives in memory. */
export interface WalletStorage {
  loadVault(): Promise<string | undefined>;
  saveVault(vault: string): Promise<void>;
  eraseVault(): Promise<void>;
  loadSession(): Promise<Session | undefined>;
  /** Also wakes the service worker when it is time to lock. */
  saveSession(session: Session): Promise<void>;
  clearSession(): Promise<void>;
}

export const AUTO_LOCK = 'auto-lock';

/**
 * `chrome.storage.local` holds the encrypted vault, and `chrome.storage.session` the key to it. Pages watch
 * the first one to notice changes, so `changedAt` marks those that do not touch the vault. It is never the
 * session that they watch, because the browser would hand them the key.
 */
export function browserStorage(): WalletStorage {
  const { alarms, storage } = chrome;
  // Content scripts can read this storage unless it is switched off. Nothing is saved before that.
  const restricted = storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  const markChange = () => storage.local.set({ changedAt: Date.now() });

  return {
    async loadVault() {
      const { vault } = await storage.local.get('vault');
      return typeof vault === 'string' ? vault : undefined;
    },
    async saveVault(vault) {
      await restricted;
      await storage.local.set({ vault });
    },
    async eraseVault() {
      // "remove" would leave earlier versions of the vault in Chrome's files. "clear" deletes the files.
      await storage.local.clear();
      await markChange();
    },
    async loadSession() {
      const { session } = await storage.session.get('session');
      return session as Session | undefined;
    },
    async saveSession(session) {
      const isNew = (await this.loadSession()) === undefined;
      await storage.session.set({ session });
      await alarms.create(AUTO_LOCK, { when: session.lockAt });
      if (isNew) await markChange();
    },
    async clearSession() {
      await storage.session.remove('session');
      await alarms.clear(AUTO_LOCK);
      await markChange();
    },
  };
}
