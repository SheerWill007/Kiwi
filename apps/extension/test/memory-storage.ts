import type { Draft, Session, WalletStorage } from '../src/background/storage.ts';

/** Storage in memory, with a clock that only moves when a test moves it. */
export function memoryStorage() {
  const disk: { vault?: string | undefined } = {};
  const memory: { session?: Session | undefined; draft?: Draft } = {};
  const clock = { now: 1_800_000_000_000 };
  /** Runs when the browser would tell the pages about a change. */
  const watchers = new Set<() => void>();
  const changed = () => {
    for (const watcher of watchers) watcher();
    return Promise.resolve();
  };

  const storage: WalletStorage = {
    loadVault: () => Promise.resolve(disk.vault),
    saveVault(vault) {
      disk.vault = vault;
      return changed();
    },
    eraseVault() {
      delete disk.vault;
      return changed();
    },
    loadSession: () => Promise.resolve(memory.session),
    saveSession(session) {
      const isNew = memory.session === undefined;
      memory.session = session;
      return isNew ? changed() : Promise.resolve();
    },
    loadDraft: () => Promise.resolve(memory.draft),
    saveDraft(draft) {
      memory.draft = draft;
      return Promise.resolve();
    },
    clearDraft() {
      delete memory.draft;
      return Promise.resolve();
    },
    clearSession() {
      delete memory.session;
      delete memory.draft;
      return changed();
    },
  };
  return { disk, memory, clock, watchers, storage };
}
