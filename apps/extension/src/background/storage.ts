import type { PackedTransaction, Token } from '@kiwi-wallet/blockchain-sdk';

/** An unlocked wallet, and when it locks itself. Chrome keeps this in memory and never writes it to disk. */
export interface Session {
  readonly sessionKey: string;
  readonly autoLockMinutes: number;
  /** Milliseconds since 1970. */
  readonly lockAt: number;
}

/** A transaction that waits for the user's approval. It is ready to sign, and in memory like the session. */
export interface Draft {
  readonly id: string;
  readonly kind: 'send' | 'speed-up' | 'cancel' | 'revoke';
  readonly transaction: PackedTransaction;
  /** The token that was shown, or `null` for the currency of the network. */
  readonly token: Token | null;
  /** Milliseconds since 1970. */
  readonly createdAt: number;
}

/** The parts of the browser that the wallet service needs. Tests use one that lives in memory. */
export interface WalletStorage {
  loadVault(): Promise<string | undefined>;
  saveVault(vault: string): Promise<void>;
  eraseVault(): Promise<void>;
  loadSession(): Promise<Session | undefined>;
  /** Also wakes the service worker when it is time to lock. */
  saveSession(session: Session): Promise<void>;
  /** Also forgets the draft. */
  clearSession(): Promise<void>;
  loadDraft(): Promise<Draft | undefined>;
  saveDraft(draft: Draft): Promise<void>;
  clearDraft(): Promise<void>;
}

export const AUTO_LOCK = 'auto-lock';

/** Tells open pages that something is new, although the vault is still the same. */
export const markChange = (): Promise<void> => chrome.storage.local.set({ changedAt: Date.now() });

/**
 * `chrome.storage.local` holds the encrypted vault, and `chrome.storage.session` the key to it. Pages watch
 * the first one to notice changes, so `changedAt` marks those that do not touch the vault. It is never the
 * session that they watch, because the browser would hand them the key.
 */
export function browserStorage(): WalletStorage {
  const { alarms, storage } = chrome;
  // Content scripts can read this storage unless it is switched off. Nothing is saved before that.
  const restricted = storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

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
      await storage.session.remove(['session', 'draft']);
      await alarms.clear(AUTO_LOCK);
      await markChange();
    },
    async loadDraft() {
      const { draft } = await storage.session.get('draft');
      return draft as Draft | undefined;
    },
    saveDraft: (draft) => storage.session.set({ draft }),
    clearDraft: () => storage.session.remove('draft'),
  };
}
