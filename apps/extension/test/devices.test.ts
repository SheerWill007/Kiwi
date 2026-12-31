// @vitest-environment node
import { importPhrase, openFromSync } from '@kiwi-wallet/wallet-core';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { describeDevice } from '../src/background/device-name.ts';
import { changePart } from '../src/background/settings.ts';
import type { Site } from '../src/background/site-settings.ts';
import { fakeServices } from './fake-services.ts';
import { type Kiwi, ME, openKiwi, PASSWORD, PHRASE, SECOND } from './open-sites.ts';

vi.mock('../../../packages/wallet-core/src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (await import('./fast-key.ts')).fastKey,
}));

const APP = 'https://app.example';
const SERVER = 'https://kiwi.example';
const DAY = 24 * 60 * 60_000;

/** The time on the server. */
const clock = { now: 0 };
let server: ReturnType<typeof fakeServices>;
let laptop: Kiwi;
let desktop: Kiwi;
/** Time passes everywhere. */
const pass = (time: number) => {
  for (const one of [clock, laptop.clock, desktop.clock]) one.now += time;
};

/** Another browser with the same wallet, that takes part in the exchange. */
async function openDevice(name: string) {
  const kiwi = await openKiwi({ hasWalletConnect: true, server, name });
  await kiwi.tell('connectServices', { server: SERVER });
  await kiwi.tell('startSync', {});
  return kiwi;
}
beforeEach(async () => {
  clock.now = 1_800_000_000_000;
  server = fakeServices(() => clock.now);
  laptop = await openDevice('Chrome on Windows');
  desktop = await openDevice('Brave on a Mac');
});

const others = (kiwi: Kiwi) => kiwi.tell('getOtherDevices', {});
/** What the desktop knows about the laptop. */
const known = async () => (await others(desktop))[0]?.connections ?? [];
const lists = () => [...([...server.lists.values()][0]?.values() ?? [])];
const end = async (at = 0) => {
  const [device] = await others(desktop);
  const connection = device?.connections[at]?.id ?? '';
  return desktop.tell('endElsewhere', { device: device?.device ?? '', connection });
};
/** What is really in the list of a device. Only somebody with the recovery phrase can read that. */
async function toldBy(name: string) {
  const wallet = await importPhrase(PASSWORD, PHRASE);
  const all = await Promise.all(
    lists().map(async ({ device, version, contents }) => {
      const place = { kind: 'connections', device, version } as const;
      const text = await openFromSync(wallet, contents, place);
      return JSON.parse(text) as { name: string; endings: { device: string }[] };
    }),
  );
  const found = all.find((one) => one.name === name);
  if (!found) throw new Error('This device has told nothing.');
  return found;
}
const sites = async (kiwi: Kiwi) => (await kiwi.tell('getSites', {})).map(({ origin }) => origin);

describe('what the other devices are connected with', () => {
  test('is shown with the name that the account has here, and the server learns nothing', async () => {
    await laptop.tell('addAccount', {});
    await laptop.connect(laptop.visit(APP), SECOND);
    pass(1000);
    await laptop.link({ name: 'Swap', url: 'https://swap.example' });
    await desktop.tell('syncNow', {});
    await desktop.tell('renameAccount', { address: SECOND, name: 'Savings' });

    expect(await others(desktop)).toEqual([
      {
        device: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
        name: 'Chrome on Windows',
        toldAt: laptop.clock.now,
        connections: [
          {
            id: expect.stringMatching(/^app [0-9a-f]{64}$/) as string,
            kind: 'app',
            name: 'Swap',
            origin: 'https://swap.example',
            account: 'Account 1',
            since: laptop.clock.now,
            isEnding: false,
          },
          {
            id: `site ${APP} ${String(laptop.clock.now - 1000)}`,
            kind: 'site',
            name: '',
            origin: APP,
            account: 'Savings',
            since: laptop.clock.now - 1000,
            isEnding: false,
          },
        ],
      },
    ]);
    expect(await others(laptop)).toMatchObject([{ name: 'Brave on a Mac', connections: [] }]);
    const seen = server.received.join('\n');
    for (const secret of ['app.example', 'Swap', 'Chrome', 'Savings', ME.slice(2, 12)]) {
      const hidden = Buffer.from(secret).toString('hex');
      expect(seen.includes(secret) && secret !== ME.slice(2, 12), secret).toBe(false);
      expect(seen, secret).not.toContain(hidden);
    }
  });

  test('is told again after every change, but not whenever something is signed', async () => {
    const site = laptop.visit(APP);
    await laptop.connect(site);
    expect(await known()).toMatchObject([{ origin: APP, account: 'Account 1' }]);

    const asked = server.asked.length;
    await site.ask('personal_sign', ['0x00', ME]);
    const { id = '' } = (await laptop.tell('getSiteRequest', {})) ?? {};
    await laptop.tell('acceptSiteRequest', { id, choice: '' });
    await laptop.rest();
    expect(server.asked).toHaveLength(asked);

    await laptop.tell('addAccount', {});
    await laptop.tell('setSiteAccount', { origin: APP, address: SECOND });
    await laptop.rest();
    expect(await known()).toMatchObject([{ account: 'Account 2' }]);
    await laptop.tell('disconnectSite', { origin: APP });
    await laptop.rest();
    expect(await known()).toEqual([]);
  });

  test('has a size that says little about how much it is', async () => {
    const [before] = lists();
    await laptop.connect(laptop.visit(APP));
    const [after] = lists();
    expect(after?.version).toBeGreaterThan(before?.version ?? 0);
    expect(after?.contents.length).toBe(before?.contents.length);
  });

  test('fits even if somebody uses far too much, and then the oldest are missing', async () => {
    const name = 'a'.repeat(60);
    const long = `${name}.${name}.${name}.example`;
    const many = Array.from({ length: 200 }, (_, at): [string, Site] => [
      `https://${String(at)}.${long}`,
      { account: ME, chainId: 1, connectedAt: laptop.clock.now + at },
    ]);
    const { sessionKey = '' } = laptop.memory.session ?? {};
    const wallet = { vault: laptop.disk.vault ?? '', sessionKey };
    const next = await changePart(wallet, 'sites', () => Object.fromEntries(many));
    laptop.disk.vault = next.vault;
    await laptop.tell('syncNow', {});
    const [own] = lists();
    expect(own?.contents.length).toBeLessThanOrEqual(2 * 64 * 1024);
    const found = await known();
    expect(found.length).toBeGreaterThan(80);
    expect(found.length).toBeLessThan(200);
    expect(found[0]?.origin).toBe(`https://199.${long}`);
  });
});

describe('ending a connection of another device', () => {
  test('happens there as soon as that device hears of it', async () => {
    const site = laptop.visit(APP);
    await laptop.connect(site);
    pass(1000);
    const app = await laptop.link();
    expect(await end(1)).toMatchObject([
      { connections: [{ isEnding: false }, { origin: APP, isEnding: true }] },
    ]);
    await end(0);
    expect(await sites(laptop)).toEqual([APP]);

    await laptop.tell('syncNow', {});
    await laptop.rest();
    expect(await sites(laptop)).toEqual([]);
    expect(await laptop.tell('getLinkedApps', {})).toEqual([]);
    expect(site.last('accountsChanged')).toEqual([]);
    expect(app.told.some(({ method }) => method === 'wc_sessionDelete')).toBe(true);
    expect(await known()).toEqual([]);
    expect((await toldBy('Brave on a Mac')).endings).toEqual([]);
    // Nothing is left to do, so nobody writes any more.
    const versions = lists().map(({ version }) => version);
    await laptop.tell('syncNow', {});
    await others(desktop);
    expect(lists().map(({ version }) => version)).toEqual(versions);
  });

  test('is only about that connection, and not about the next one with the same website', async () => {
    const site = laptop.visit(APP);
    await laptop.connect(site);
    await end();
    // Before the laptop hears of it, its user connects the same website again.
    server.before.answer = () => Promise.reject(new TypeError('Failed to fetch'));
    await laptop.tell('disconnectSite', { origin: APP });
    pass(1000);
    await laptop.connect(site);
    server.before.answer = () => undefined;
    await laptop.tell('syncNow', {});
    expect(await sites(laptop)).toEqual([APP]);
    expect(await known()).toMatchObject([{ origin: APP, isEnding: false }]);
  });

  test('waits until the other device is unlocked', async () => {
    await laptop.connect(laptop.visit(APP));
    await laptop.tell('lock', {});
    await end();
    await laptop.rest();
    expect(await known()).toMatchObject([{ isEnding: true }]);
    await laptop.tell('unlock', { password: PASSWORD });
    await laptop.tell('syncNow', {});
    expect(await sites(laptop)).toEqual([]);
  });

  test('means nothing for a device or a connection that does not exist', async () => {
    await laptop.connect(laptop.visit(APP));
    const [{ device, connections } = { device: '', connections: [] }] = await others(desktop);
    const [connection] = connections;
    for (const wish of [
      { device: crypto.randomUUID(), connection: connection?.id ?? '' },
      { device, connection: `site ${APP} 1` },
    ]) {
      expect(await desktop.tell('endElsewhere', wish)).toMatchObject([
        { connections: [{ isEnding: false }] },
      ]);
    }
  });
});

test('nothing comes back after the user has deleted everything on another device', async () => {
  await laptop.connect(laptop.visit(APP));
  await laptop.tell('lock', {});
  await desktop.tell('stopSync', { isEverywhere: true });
  // The session of the laptop is over by then, and it could just sign in again.
  pass(31 * DAY);
  await laptop.tell('unlock', { password: PASSWORD });
  await laptop.tell('disconnectSite', { origin: APP });
  await laptop.rest();
  expect(server.lists.size).toBe(0);
  expect(server.metadata.size).toBe(0);
  expect(await laptop.tell('getState', {})).toMatchObject({ services: { syncedAt: null } });
});

describe('a device', () => {
  test('takes its list along when it stops', async () => {
    await laptop.connect(laptop.visit(APP));
    await laptop.tell('stopSync', { isEverywhere: false });
    expect(await others(desktop)).toEqual([]);
    expect(lists()).toHaveLength(1);
    expect(await others(laptop)).toEqual([]);
    await desktop.tell('stopSync', { isEverywhere: true });
    expect(server.lists.size).toBe(0);
  });

  test('is another one after its backup was restored somewhere else', async () => {
    await laptop.connect(laptop.visit(APP));
    const backup = await laptop.tell('getBackupFile', {});
    const phone = await openKiwi({ server, name: 'Edge on Windows' });
    await phone.tell('eraseWallet', {});
    await phone.tell('restoreBackup', { backup, password: PASSWORD });
    await phone.tell('syncNow', {});
    expect(lists()).toHaveLength(3);
    const names = (await others(phone)).map(({ name }) => name);
    expect(names.sort()).toEqual(['Brave on a Mac', 'Chrome on Windows']);

    // Both are connected with the same website, since the same moment. Only one of them is meant.
    const own = (await others(desktop)).find(({ name }) => name === 'Edge on Windows');
    const wish = { device: own?.device ?? '', connection: own?.connections[0]?.id ?? '' };
    await desktop.tell('endElsewhere', wish);
    expect((await toldBy('Brave on a Mac')).endings).toHaveLength(1);
    await laptop.tell('syncNow', {});
    await phone.tell('syncNow', {});
    expect([await sites(laptop), await sites(phone)]).toEqual([[APP], []]);
  });

  test('writes its list again now and then, so that nobody takes it for gone', async () => {
    const versions = () => lists().map(({ version }) => version);
    const before = versions();
    pass(29 * DAY);
    await laptop.tell('unlock', { password: PASSWORD });
    await others(laptop);
    expect(versions()).toEqual(before);
    // That is after its session, so it signs in again by itself.
    pass(2 * DAY);
    await laptop.tell('unlock', { password: PASSWORD });
    await others(laptop);
    expect(versions()).not.toEqual(before);
  });

  test('can write from two windows at the same time', async () => {
    await laptop.connect(laptop.visit(APP));
    let isFirst = true;
    server.before.answer = async (question) => {
      if (!question.startsWith('PUT connected-dapps') || !isFirst) return;
      isFirst = false;
      await desktop.connect(desktop.visit('https://other.example'));
    };
    expect(await end()).toMatchObject([{ connections: [{ isEnding: true }] }]);
    expect(isFirst).toBe(false);
    server.before.answer = () => undefined;
    // Neither the new website nor the wish of the other window is lost.
    expect(await others(laptop)).toMatchObject([
      { connections: [{ origin: 'https://other.example' }] },
    ]);
    expect(await sites(laptop)).toEqual([]);
  });

  test('that nobody can read does not stand in the way of the others', async () => {
    const phone = await openDevice('Edge on Windows');
    await phone.connect(phone.visit(APP));
    const all = [...server.lists.values()][0];
    const [first] = lists();
    if (!all || !first) throw new Error('Nothing was stored.');
    all.set(first.device, { ...first, contents: `${first.contents.slice(0, -2)}00` });
    expect((await others(desktop)).map(({ name }) => name)).toEqual(['Edge on Windows']);
    // It writes a new one the next time.
    await laptop.tell('syncNow', {});
    expect(await others(desktop)).toHaveLength(2);
  });

  test('works with a server that does not know such lists yet', async () => {
    const { fetch } = server;
    vi.spyOn(server, 'fetch').mockImplementation((url, request) =>
      (url as string).includes('connected-dapps')
        ? Promise.resolve(new Response('{}', { status: 404 }))
        : fetch(url, request),
    );
    const old = await openDevice('Old');
    await old.tell('renameAccount', { address: ME, name: 'Rent' });
    await old.rest();
    expect(await others(old)).toEqual([]);
    const { size } = server.sessions;
    await old.tell('stopSync', { isEverywhere: false });
    expect(server.sessions.size).toBe(size - 1);
    vi.restoreAllMocks();
    await desktop.tell('syncNow', {});
    expect(await desktop.tell('getState', {})).toMatchObject({ accounts: [{ name: 'Rent' }] });
  });

  test.each<[string, string[], string]>([
    ['win', ['Not_A Brand', 'Chromium', 'Google Chrome'], 'Chrome on Windows'],
    ['mac', ['Brave', 'Not)A;Brand', 'Chromium'], 'Brave on a Mac'],
    ['linux', ['Chromium', 'Microsoft Edge', '(Not(A:Brand'], 'Edge on Linux'],
    ['cros', ['Chromium', 'Not=A?Brand'], 'Chromium on a Chromebook'],
    ['fuchsia', [], 'Chromium on another system'],
  ])('is called what it is: %s with %j', (system, brands, name) => {
    expect(describeDevice(system, brands)).toBe(name);
  });
});
