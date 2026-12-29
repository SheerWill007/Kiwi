import type { Memory, Session, WalletStorage } from '../src/background/storage.ts';

/** Storage in memory, with a clock that only moves when a test moves it. */
export function memoryStorage() {
  const disk: { vault?: string | undefined } = {};
  const memory: { session?: Session | undefined } & { -readonly [N in keyof Memory]?: Memory[N] } =
    {};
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
    clearSession() {
      delete memory.session;
      delete memory.draft;
      delete memory.siteDraft;
      return changed();
    },
    // Chrome hands out a copy too.
    recall: <N extends keyof Memory>(name: N) =>
      Promise.resolve(structuredClone(memory[name]) as Memory[N] | undefined),
    remember(name, value) {
      memory[name] = structuredClone(value);
      return Promise.resolve();
    },
    forget(name) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- The names are ours.
      delete memory[name];
      return Promise.resolve();
    },
    markChange: changed,
  };
  return { disk, memory, clock, watchers, storage };
}
