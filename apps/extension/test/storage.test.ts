// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { AUTO_LOCK, browserStorage } from '../src/background/storage.ts';

/** Just enough of Chrome to record, in order, what is asked of it. */
function fakeChrome(calls: string[]) {
  const area = (name: string) => {
    const items = new Map<string, unknown>();
    return {
      items,
      get: (key: string) => Promise.resolve(items.has(key) ? { [key]: items.get(key) } : {}),
      set: (values: object) => {
        calls.push(`${name}.set ${Object.keys(values).join()}`);
        for (const [key, value] of Object.entries(values)) items.set(key, value);
        return Promise.resolve();
      },
      remove: (keys: string | string[]) => {
        calls.push(`${name}.remove ${[keys].flat().join()}`);
        for (const key of [keys].flat()) items.delete(key);
        return Promise.resolve();
      },
      clear: () => {
        calls.push(`${name}.clear`);
        items.clear();
        return Promise.resolve();
      },
      setAccessLevel: async ({ accessLevel }: { accessLevel: string }) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        calls.push(`${name}.access ${accessLevel}`);
      },
    };
  };
  const alarms = {
    create: (name: string, { when }: { when: number }) =>
      Promise.resolve(void calls.push(`alarm ${name} at ${String(when)}`)),
    clear: (name: string) => Promise.resolve(void calls.push(`alarm ${name} off`)),
  };
  return { storage: { local: area('local'), session: area('session') }, alarms };
}

let calls: string[];
let fake: ReturnType<typeof fakeChrome>;

beforeEach(() => {
  calls = [];
  fake = fakeChrome(calls);
  vi.stubGlobal('chrome', fake);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const SESSION = { sessionKey: 'the key', autoLockMinutes: 15, lockAt: 1234 };

test('shuts content scripts out before it saves anything', async () => {
  await browserStorage().saveVault('encrypted');
  expect(calls).toEqual(['local.access TRUSTED_CONTEXTS', 'local.set vault']);
});

test('keeps the key in session memory only', async () => {
  const storage = browserStorage();
  await storage.saveVault('encrypted');
  await storage.saveSession(SESSION);
  expect(await storage.loadSession()).toEqual(SESSION);
  expect([...fake.storage.local.items.values()]).not.toContain('the key');
});

test('keeps a transaction that waits for approval in memory only, and not longer than the session', async () => {
  const storage = browserStorage();
  const draft = { id: '1', token: null, site: null, transaction: {}, createdAt: 0 };
  await storage.remember('draft', draft);
  await storage.remember('siteDraft', { ...draft, site: 'https://app.example' });
  expect(await storage.recall('draft')).toEqual(draft);
  expect(fake.storage.local.items.size).toBe(0);
  await storage.clearSession();
  expect(await storage.recall('draft')).toBeUndefined();
  expect(await storage.recall('siteDraft')).toBeUndefined();
});

test('sets the alarm with every session, and tells the pages about new ones', async () => {
  const storage = browserStorage();
  await storage.saveSession(SESSION);
  await storage.saveSession({ ...SESSION, lockAt: 5678 });
  await storage.clearSession();
  expect(calls.filter((call) => !call.includes('access'))).toEqual([
    'session.set session',
    `alarm ${AUTO_LOCK} at 1234`,
    'local.set changedAt',
    'session.set session',
    `alarm ${AUTO_LOCK} at 5678`,
    'session.remove session,draft,siteDraft',
    `alarm ${AUTO_LOCK} off`,
    'local.set changedAt',
  ]);
});

test('erases the vault with "clear", which also deletes the earlier versions in Chrome’s files', async () => {
  const storage = browserStorage();
  await storage.saveVault('encrypted');
  calls.length = 0;
  await storage.eraseVault();
  expect(await storage.loadVault()).toBeUndefined();
  expect(calls).toEqual(['local.clear', 'local.set changedAt']);
});
