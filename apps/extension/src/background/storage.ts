import type { PackedTransaction, SentItem, Token } from '@kiwi-wallet/blockchain-sdk';

import type { SiteMemory } from './site-memory.ts';

/** An unlocked wallet, and when it locks itself. Chrome keeps this in memory and never writes it to disk. */
export interface Session {
  readonly sessionKey: string;
  readonly autoLockMinutes: number;
  /** Milliseconds since 1970. */
  readonly lockAt: number;
}

export type ItemNames = Pick<SentItem, 'name' | 'collection'>;

/** A transaction that waits for the user's approval. It is ready to sign, and in memory like the session. */
export interface Draft {
  readonly id: string;
  readonly transaction: PackedTransaction;
  /** The token that was shown, or `null` for the currency of the network. */
  readonly token: Token | null;
  /** The names of the NFT that was shown. */
  readonly names?: ItemNames;
  /** The website that wants this, or `null` if it is the user's own idea. */
  readonly site: string | null;
  /** Whether only an app itself says that it is this website, because it is not in this browser. */
  readonly isClaimed?: true;
  /** The question that this is the answer to. */
  readonly question?: string;
  /** Milliseconds since 1970. */
  readonly createdAt: number;
}

/**
 * What is kept in memory besides the session. It survives when the browser stops the service worker, and is gone when
 * the browser closes. Nothing in here ever reaches the disk.
 */
export interface Memory extends SiteMemory {
  /** What the user is about to send. */
  readonly draft: Draft;
  /** What a website wants the user to send. It has its own place, so that neither takes the other's. */
  readonly siteDraft: Draft;
}

/** The parts of the browser that the wallet service needs. Tests use one that lives in memory. */
export interface WalletStorage {
  loadVault(): Promise<string | undefined>;
  saveVault(vault: string): Promise<void>;
  eraseVault(): Promise<void>;
  loadSession(): Promise<Session | undefined>;
  /** Also wakes the service worker when it is time to lock. */
  saveSession(session: Session): Promise<void>;
  /** Also forgets the drafts. */
  clearSession(): Promise<void>;
  recall<N extends keyof Memory>(name: N): Promise<Memory[N] | undefined>;
  remember<N extends keyof Memory>(name: N, value: Memory[N]): Promise<void>;
  forget(name: keyof Memory): Promise<void>;
  /** Tells open pages that something is new, although the vault is still the same. */
  markChange(): Promise<void>;
}

export const AUTO_LOCK = 'auto-lock';

/** What must not outlive the session. */
const OF_THE_SESSION = ['session', 'draft', 'siteDraft'];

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
      await this.markChange();
    },
    async loadSession() {
      const { session } = await storage.session.get('session');
      return session as Session | undefined;
    },
    async saveSession(session) {
      const isNew = (await this.loadSession()) === undefined;
      await storage.session.set({ session });
      await alarms.create(AUTO_LOCK, { when: session.lockAt });
      if (isNew) await this.markChange();
    },
    async clearSession() {
      await storage.session.remove(OF_THE_SESSION);
      await alarms.clear(AUTO_LOCK);
      await this.markChange();
    },
    async recall<N extends keyof Memory>(name: N) {
      const found = await storage.session.get(name);
      return found[name] as Memory[N] | undefined;
    },
    remember: (name, value) => storage.session.set({ [name]: value }),
    forget: (name) => storage.session.remove(name),
    markChange: () => storage.local.set({ changedAt: Date.now() }),
  };
}
