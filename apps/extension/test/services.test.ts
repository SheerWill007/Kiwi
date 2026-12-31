// @vitest-environment node
import { DEFAULT_SETTINGS, Services, unpackTransaction } from '@kiwi-wallet/blockchain-sdk';
import { importPhrase, openFromSync, sealForSync } from '@kiwi-wallet/wallet-core';
import { decodeFunctionData, erc20Abi } from 'viem';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { type InTurn, type Later, takeTurns } from '../src/background/requests.ts';
import { createWalletService, type WalletService } from '../src/background/service.ts';
import type { RequestName } from '../src/protocol.ts';
import { fakeInternet } from './fake-internet.ts';
import { type FakeServices, fakeServices } from './fake-services.ts';
import { fakeWindows } from './fake-windows.ts';
import { memoryStorage } from './memory-storage.ts';

vi.mock('../../../packages/wallet-core/src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (await import('./fast-key.ts')).fastKey,
}));

const PASSWORD = 'a long enough password';
const PHRASE = `${'test '.repeat(11)}junk`;
const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const SECOND = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const ALICE = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const ETHER = 10n ** 18n;
const DAY = 86_400_000;
const HASH = `0x${'ab'.repeat(32)}`;

const directly: InTurn = (action) => action();
const now = async <T>(later: Promise<Later<T>>) => (await later).run(directly);
const placeOf = (version: number) => ({ kind: 'settings', version }) as const;
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

let server: FakeServices;
let device: ReturnType<typeof newDevice>;

/** A browser with Kiwi in it. All devices see the same blockchain and the same server. */
function newDevice() {
  const world = memoryStorage();
  const internet = fakeInternet(() => world.clock.now);
  const service: WalletService = createWalletService({
    storage: world.storage,
    connections: internet.connections,
    windows: fakeWindows(),
    inTurn: takeTurns(),
    now: () => world.clock.now,
    openServices: (address) => new Services(address, { fetch: server.fetch }),
  });
  return { world, internet, service };
}
const connect = ({ service }: typeof device) =>
  now(service.connectServices({ server: 'https://kiwi.example' }));
const services = async ({ service }: typeof device) => {
  const state = await service.getState({});
  return state.status === 'unlocked' ? state.services : undefined;
};

beforeEach(async () => {
  const { clock } = memoryStorage();
  server = fakeServices(() => clock.now);
  device = newDevice();
  await device.service.importPhrase({ phrase: PHRASE, password: PASSWORD });
  device.internet.chain(1).give(ME, 5n * ETHER);
  device.internet.chain(1).give(ALICE, ETHER);
});

describe('without a server', () => {
  test('nobody asks one, and everything else works', async () => {
    const { service, internet } = device;
    expect(await services(device)).toBeNull();
    await service.addAccount({});
    await service.renameAccount({ address: SECOND, name: 'Savings' });
    await service.afterwards('renameAccount', directly);
    await service.selectAccount({ address: ME });
    const { id } = await now(service.prepareTransfer({ to: ALICE, token: '', amount: '1' }));
    await now(service.approve({ id }));
    internet.chain(1).mine();
    await now(service.followActivity({}));
    expect((await service.getActivity({}))[0]?.status).toBe('confirmed');
    expect(await service.news()).toBeNull();
    expect(server.asked).toEqual([]);
  });

  test('requests that need one say so', async () => {
    const { service } = device;
    expect(await codeOf(service.getPrices({}))).toBe('bad-request');
    expect(await codeOf(service.findListedTokens({ text: 'x' }))).toBe('bad-request');
    expect(await codeOf(service.connectAccount({}))).toBe('bad-request');
    expect(await codeOf(service.startSync({}))).toBe('bad-request');
    expect(await codeOf(now(service.getPayments({ before: '' })))).toBe('services-signed-out');
    expect(await now(service.syncNow({}))).toBeNull();
    expect(server.asked).toEqual([]);
  });
});

test.each(['offline', 'broken', 'slow'])('a server that is %s holds nobody up', async (problem) => {
  const { service, internet } = device;
  await connect(device);
  server.before.answer = () => {
    if (problem === 'slow') return new Promise(() => undefined);
    throw problem === 'offline' ? new TypeError('Failed to fetch') : new Error('500');
  };
  await service.addAccount({});
  await service.selectAccount({ address: ME });
  expect((await now(service.getBalances({}))).native).toBe('5');
  const { id } = await now(service.prepareTransfer({ to: ALICE, token: '', amount: '1' }));
  await now(service.approve({ id }));
  internet.chain(1).mine();
  await now(service.followActivity({}));
  expect((await service.getActivity({}))[0]?.status).toBe('confirmed');
});

describe('connecting', () => {
  test('proves whose account it is, and tells the server about no other one', async () => {
    await device.service.addAccount({});
    await device.service.selectAccount({ address: ME });
    await connect(device);
    expect(await services(device)).toEqual({
      host: 'kiwi.example',
      isConnected: true,
      accounts: 1,
      syncedAt: null,
    });
    expect([...server.sessions.values()]).toEqual([{ address: ME, purpose: 'account' }]);
    expect(server.received.join('\n').toLowerCase()).not.toContain(SECOND.toLowerCase());
  });

  test('is possible with one server at a time', async () => {
    await connect(device);
    const second = now(device.service.connectServices({ server: 'https://other.example' }));
    expect(await codeOf(second)).toBe('bad-request');
    expect(await services(device)).toMatchObject({ host: 'kiwi.example', accounts: 1 });
  });

  test('leaves nothing readable on the disk', async () => {
    await connect(device);
    const [token = ''] = server.sessions.keys();
    expect(device.world.disk.vault).not.toContain(token);
    expect(device.world.disk.vault).not.toContain('kiwi.example');
  });

  test('signs nothing for a server that is not one of Kiwi', async () => {
    server.before.answer = (question) => {
      if (question === 'GET networks') throw new Error('This is a web shop.');
    };
    expect(await codeOf(connect(device))).toBe('services-offline');
    expect(server.asked).toEqual(['GET networks']);
    expect(await services(device)).toBeNull();
  });

  test.each(['http://kiwi.example', 'https://kiwi.example/some/path', 'kiwi.example'])(
    'is not possible with %s',
    async (address) => {
      const attempt = now(device.service.connectServices({ server: address }));
      expect(await codeOf(attempt)).toMatch(/^(?:server-address|services-refused)$/);
      expect(server.asked).toEqual([]);
    },
  );

  test('stops if the wallet gets locked in the middle', async () => {
    server.before.answer = async (question) => {
      if (question === 'POST auth/challenges') await device.service.lock({});
    };
    expect(await codeOf(connect(device))).toBe('locked');
    expect(server.asked).not.toContain('POST auth/sessions');
  });

  test('is a decision for every account', async () => {
    await connect(device);
    await device.service.addAccount({});
    expect(await services(device)).toMatchObject({ isConnected: false, accounts: 1 });
    expect(await codeOf(now(device.service.getPortfolio({})))).toBe('services-signed-out');
    await now(device.service.connectAccount({}));
    expect(await services(device)).toMatchObject({ isConnected: true, accounts: 2 });
  });
});

describe('a session', () => {
  beforeEach(() => connect(device));

  test('is renewed when its time is over', async () => {
    device.world.clock.now += 30 * DAY;
    await device.service.unlock({ password: PASSWORD });
    await now(device.service.getPortfolio({}));
    expect(server.asked.filter((question) => question === 'POST auth/sessions')).toHaveLength(2);
    expect(await services(device)).toMatchObject({ isConnected: true });
  });

  test('stays over if somebody has ended it on another device', async () => {
    server.sessions.clear();
    expect(await codeOf(now(device.service.getPortfolio({})))).toBe('services-signed-out');
    expect(await services(device)).toMatchObject({ isConnected: false });
    expect(server.asked.filter((question) => question === 'POST auth/sessions')).toHaveLength(1);
  });

  test('opens news only while the wallet is open', async () => {
    const source = await device.service.news();
    expect(source?.key).toContain('kiwi_');
    await device.service.lock({});
    expect(await device.service.news()).toBeNull();
    await device.service.unlock({ password: PASSWORD });
    expect((await device.service.news())?.key).toBe(source?.key);
    await device.service.addAccount({});
    expect(await device.service.news()).toBeNull();
  });
});

describe('disconnecting', () => {
  beforeEach(async () => {
    await connect(device);
    await device.service.addAccount({});
    await now(device.service.connectAccount({}));
  });

  test('deletes what the server has about this account', async () => {
    await now(device.service.disconnectAccount({}));
    expect([...server.sessions.values()].map(({ address }) => address)).toEqual([ME]);
    expect(await services(device)).toMatchObject({ isConnected: false, accounts: 1 });
  });

  test('from the server deletes everything there', async () => {
    await now(device.service.startSync({}));
    expect(server.metadata.size).toBe(1);
    await now(device.service.disconnectServices({ isForced: false }));
    expect(server.sessions.size + server.metadata.size).toBe(0);
    expect(await services(device)).toBeNull();
  });

  test('needs an answer, unless the user insists', async () => {
    server.before.answer = () => {
      throw new TypeError('Failed to fetch');
    };
    const { service } = device;
    expect(await codeOf(now(service.disconnectAccount({})))).toBe('services-offline');
    expect(await codeOf(now(service.disconnectServices({ isForced: false })))).toBe(
      'services-offline',
    );
    expect(await services(device)).toMatchObject({ accounts: 2 });
    await now(service.disconnectServices({ isForced: true }));
    expect(await services(device)).toBeNull();
  });
});

describe('payments', () => {
  const payment = {
    chainId: 1,
    transaction: HASH,
    block: 1000,
    time: '2027-01-01T12:00:00Z',
    sender: ALICE,
    recipient: ME,
    token: null,
    amount: String(ETHER / 2n),
  };
  const token = { address: USDC, symbol: 'FAKE', name: 'Fake', decimals: 2, isVerified: false };
  const load = () => now(device.service.getPayments({ before: '' }));
  beforeEach(() => connect(device));

  test('are described from the view of the account', async () => {
    server.shown.transfers = [
      payment,
      { ...payment, sender: ME, recipient: ALICE },
      { ...payment, sender: ME, recipient: ME },
      { ...payment, sender: null, transaction: null },
    ];
    const { payments, since } = await load();
    expect(since).toBeLessThan(device.world.clock.now);
    expect(payments[0]).toEqual({
      hash: HASH,
      block: 1000,
      time: Date.parse(payment.time),
      isIncoming: true,
      other: ALICE,
      imitates: null,
      token: null,
      tokenImitates: null,
      amount: '0.5',
      symbol: 'ETH',
    });
    expect(payments.map(({ isIncoming, other }) => [isIncoming, other])).toEqual([
      [true, ALICE],
      [false, ALICE],
      [false, ME],
      [true, null],
    ]);
  });

  test('call a token by its real name, and point out one that only pretends', async () => {
    server.shown.transfers = [
      { ...payment, token, amount: '1500000' },
      { ...payment, token: { ...token, address: ALICE, symbol: 'U5DC' }, amount: '100' },
    ];
    const [real, fake] = (await load()).payments;
    expect(real).toMatchObject({ amount: '1.5', symbol: 'USDC', tokenImitates: null });
    expect(real?.token?.isVerified).toBe(true);
    expect(fake).toMatchObject({ amount: '1', symbol: 'U5DC', tokenImitates: 'USDC' });
  });

  test('warn about a sender that only looks like somebody known', async () => {
    const { service, internet } = device;
    const { id } = await now(service.prepareTransfer({ to: ALICE, token: '', amount: '1' }));
    await now(service.approve({ id }));
    internet.chain(1).mine();
    await now(service.followActivity({}));
    const poison = `${ALICE.slice(0, 6)}${'0'.repeat(32)}${ALICE.slice(-4)}`;
    server.shown.transfers = [{ ...payment, sender: poison }];
    expect((await load()).payments[0]?.imitates).toBe(ALICE);
  });

  test('do not look complete on a network that the server does not know', async () => {
    server.shown.networks = [137];
    expect((await load()).since).toBeNull();
  });
});

describe('a permission to spend a token', () => {
  test('is taken back with an ordinary transaction that the user approves', async () => {
    const { service, internet } = device;
    const { cautions, id, ...review } = await now(
      service.prepareRevoke({ token: USDC, spender: ALICE.toLowerCase() }),
    );
    expect(review).toMatchObject({ kind: 'revoke', recipient: ALICE, amount: '0', symbol: 'USDC' });
    expect(cautions).toEqual([]);
    await now(service.approve({ id }));
    expect((await service.getActivity({}))[0]).toMatchObject({
      kind: 'revoke',
      recipient: ALICE,
      symbol: 'USDC',
      status: 'pending',
    });
    const draft = device.world.memory.draft;
    expect(draft).toBeUndefined();
    expect(internet.chain(1).waiting()).toHaveLength(1);
  });

  test('says exactly that in the transaction', async () => {
    await now(device.service.prepareRevoke({ token: USDC, spender: ALICE }));
    const { draft } = device.world.memory;
    if (!draft) throw new Error('Nothing waits for approval.');
    const { to, data } = unpackTransaction(draft.transaction);
    expect(to).toBe(USDC);
    expect(decodeFunctionData({ abi: erc20Abi, data })).toEqual({
      functionName: 'approve',
      args: [ALICE, 0n],
    });
  });

  test('can be one for a token that is not in the list', async () => {
    const token = { address: SECOND, symbol: 'ODD', name: 'Odd', decimals: 0 } as const;
    device.internet.chain(1).addToken(token);
    const { service } = device;
    const review = await now(service.prepareRevoke({ token: SECOND, spender: ALICE }));
    expect(review).toMatchObject({ symbol: 'ODD', token: { isVerified: false } });
    await now(service.approve({ id: review.id }));
    const [sent] = await service.getActivity({});
    expect(sent?.symbol).toBe('ODD');
    expect((await service.getTokens({})).map(({ symbol }) => symbol)).not.toContain('ODD');
    // It can also be made faster, or be given up.
    const faster = await now(
      service.prepareReplacement({ hash: sent?.hash ?? '', kind: 'speed-up' }),
    );
    expect(faster).toMatchObject({ symbol: 'ODD', recipient: ALICE, token: { address: SECOND } });
    await now(service.approve({ id: faster.id }));
    expect((await service.getActivity({}))[0]).toMatchObject({ kind: 'revoke', symbol: 'ODD' });
  });
});

test('the server hears about a transaction that was sent', async () => {
  await connect(device);
  const { service } = device;
  const { id } = await now(service.prepareTransfer({ to: ALICE, token: '', amount: '1' }));
  const hash = await now(service.approve({ id }));
  await vi.waitFor(() => {
    expect(server.followed).toEqual([hash]);
  });
});

test('the server does not hear about it from another account', async () => {
  await connect(device);
  const { service } = device;
  await service.addAccount({});
  await now(service.connectAccount({}));
  await service.selectAccount({ address: ME });
  const { id } = await now(service.prepareTransfer({ to: ALICE, token: '', amount: '1' }));
  await service.selectAccount({ address: SECOND });
  await now(service.approve({ id }));
  // Long enough for a request that would be wrong.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(device.internet.chain(1).waiting()).toHaveLength(1);
  expect(server.followed).toEqual([]);
});

test('tokens from the lists of others are never verified', async () => {
  await connect(device);
  const listed = { address: ALICE, symbol: 'USDC', name: 'USD Coin', decimals: 6, list: 'Uniswap' };
  server.shown.tokens = [
    { ...listed, isVerified: true },
    { ...listed, address: USDC, isVerified: false, list: null },
  ];
  const found = await now(device.service.findListedTokens({ text: 'usd' }));
  expect(found.map(({ isVerified, imitates }) => [isVerified, imitates])).toEqual([
    [false, 'USDC'],
    [true, null],
  ]);
});

describe('names and settings on several devices', () => {
  const NETWORK = { chainId: 1234, name: 'Mine', symbol: 'MIN', server: 'https://node.example/' };
  let other: typeof device;

  const change = async <N extends RequestName>(
    { service }: typeof device,
    name: N,
    fields: Parameters<WalletService[N]>[0],
  ) => {
    await (service[name] as (fields: unknown) => Promise<unknown>)(fields);
    await service.afterwards(name, directly);
  };
  const sync = ({ service }: typeof device) => now(service.syncNow({}));
  const names = async ({ service }: typeof device) => {
    const state = await service.getState({});
    return state.status === 'unlocked' ? state.accounts.map(({ name }) => name) : [];
  };
  const networks = async ({ service }: typeof device) => {
    const state = await service.getState({});
    return state.status === 'unlocked'
      ? state.networks.filter(({ isBuiltIn }) => !isBuiltIn).map(({ name }) => name)
      : [];
  };

  beforeEach(async () => {
    other = newDevice();
    await other.service.importPhrase({ phrase: PHRASE, password: 'another long password' });
    await connect(device);
    await connect(other);
  });

  test('are exchanged only after somebody has turned it on', async () => {
    await change(device, 'renameAccount', { address: ME, name: 'Savings' });
    expect(server.metadata.size).toBe(0);
    await now(device.service.startSync({}));
    expect((await services(device))?.syncedAt).toBe(device.world.clock.now);
    expect(await names(other)).toEqual(['Account 1']);
  });

  test('arrive on a new device, with accounts that it derives itself', async () => {
    await device.service.renameAccount({ address: ME, name: 'Rent' });
    await device.service.addAccount({});
    await device.service.renameAccount({ address: SECOND, name: 'Savings' });
    await device.service.addKiwi3Accounts({ numbers: [7] });
    await device.service.addNetwork(NETWORK);
    await device.service.hideToken({ address: USDC, isHidden: true }).catch(() => undefined);
    await now(device.service.startSync({}));
    await now(other.service.startSync({}));
    expect(await names(other)).toEqual(['Rent', 'Savings', 'Kiwi 3.0 account 7']);
    expect(await networks(other)).toEqual(['Mine']);
    // The account and the network in use stay what they are.
    expect(await other.service.getState({})).toMatchObject({ selected: ME, network: 1 });
  });

  test('cannot be read by the server, which does not learn whose they are', async () => {
    await device.service.renameAccount({ address: ME, name: 'Savings' });
    await now(device.service.startSync({}));
    const [[address, { contents }] = ['', { contents: '' }]] = [...server.metadata];
    expect(address).not.toBe(ME);
    expect(Buffer.from(contents, 'hex').includes('Savings')).toBe(false);
    expect(server.received.join('\n')).not.toContain('Savings');
  });

  test('come together when both devices change something', async () => {
    await change(device, 'addAccount', {});
    await now(device.service.startSync({}));
    await now(other.service.startSync({}));
    // Neither of them hears about the other in between.
    await device.service.renameAccount({ address: ME, name: 'Rent' });
    await other.service.renameAccount({ address: SECOND, name: 'Travel' });
    await other.service.addNetwork(NETWORK);
    await sync(device);
    await sync(other);
    await sync(device);
    expect(await names(device)).toEqual(['Rent', 'Travel']);
    expect(await names(other)).toEqual(['Rent', 'Travel']);
    expect(await networks(device)).toEqual(['Mine']);
    const { version } = [...server.metadata.values()][0] ?? {};
    await sync(other);
    await sync(device);
    // Then there is nothing more to say.
    expect([...server.metadata.values()][0]?.version).toBe(version);
  });

  test('are removed everywhere, except for accounts', async () => {
    await device.service.addNetwork(NETWORK);
    await now(device.service.startSync({}));
    await now(other.service.startSync({}));
    await change(other, 'removeNetwork', { chainId: NETWORK.chainId });
    await sync(device);
    expect(await networks(device)).toEqual([]);
    expect(await device.service.getState({})).toMatchObject({ network: DEFAULT_SETTINGS.selected });
  });

  test('leave out networks whose address could contain a key', async () => {
    const secret = { ...NETWORK, server: 'https://node.example/v2/my-secret-key' };
    await device.service.addNetwork(secret);
    await now(device.service.startSync({}));
    await now(other.service.startSync({}));
    expect(await networks(other)).toEqual([]);
    // The other device has the same network with a public server. Neither takes it from the other.
    await change(other, 'addNetwork', NETWORK);
    await sync(device);
    await change(device, 'renameAccount', { address: ME, name: 'Rent' });
    await sync(other);
    expect(await networks(other)).toEqual(['Mine']);
    const state = await device.service.getState({});
    const own = state.status === 'unlocked' ? state.networks.at(-1)?.servers : [];
    expect(own).toEqual([secret.server]);
  });

  test('stay with the others when one device changes to a private server', async () => {
    await device.service.addNetwork(NETWORK);
    await now(device.service.startSync({}));
    await now(other.service.startSync({}));
    const server = 'https://node.example/v2/my-secret-key';
    await change(device, 'setServer', { chainId: NETWORK.chainId, server });
    await sync(other);
    expect(await networks(other)).toEqual(['Mine']);
    expect(JSON.stringify(await other.service.getState({}))).not.toContain('my-secret-key');
  });

  test('survive two devices that write at the same time', async () => {
    await now(device.service.startSync({}));
    await now(other.service.startSync({}));
    await device.service.renameAccount({ address: ME, name: 'Rent' });
    await other.service.addNetwork(NETWORK);
    let isFirst = true;
    server.before.answer = async (question) => {
      if (question !== 'PUT metadata' || !isFirst) return;
      isFirst = false;
      await sync(other);
    };
    await sync(device);
    server.before.answer = () => undefined;
    await sync(other);
    expect(await names(other)).toEqual(['Rent']);
    expect(await networks(device)).toEqual(['Mine']);
  });

  test('do not go back when the server has lost something', async () => {
    await now(device.service.startSync({}));
    const [[address, old] = []] = [...server.metadata];
    await change(device, 'renameAccount', { address: ME, name: 'Rent' });
    if (address === undefined || old === undefined) throw new Error('Nothing was stored.');
    server.metadata.set(address, old);
    await sync(device);
    expect(await names(device)).toEqual(['Rent']);
  });

  test('are refused if somebody else wrote them', async () => {
    await now(device.service.startSync({}));
    const [[address, { contents, version }] = ['', { contents: '', version: 0 }]] = [
      ...server.metadata,
    ];
    server.metadata.set(address, { version: version + 1, contents });
    expect(await codeOf(sync(device))).toBe('sync-unreadable');
    expect(await names(device)).toEqual(['Account 1']);
  });

  test('keep what a newer Kiwi has added', async () => {
    await now(device.service.startSync({}));
    const [[address, { contents, version }] = ['', { contents: '', version: 0 }]] = [
      ...server.metadata,
    ];
    const wallet = await importPhrase(PASSWORD, PHRASE);
    const { items, format } = JSON.parse(
      await openFromSync(wallet, contents, placeOf(version)),
    ) as {
      items: object;
      format: number;
    };
    const newer = JSON.stringify({ format, items: { ...items, 'contact 1': 'Alice' } });
    const sealed = await sealForSync(wallet, newer, placeOf(version + 1));
    server.metadata.set(address, { version: version + 1, contents: sealed });

    await sync(device);
    await change(device, 'renameAccount', { address: ME, name: 'Rent' });
    const last = [...server.metadata.values()][0] ?? { contents: '', version: 0 };
    expect(last.version).toBe(version + 2);
    expect(JSON.parse(await openFromSync(wallet, last.contents, placeOf(last.version)))).toEqual({
      format,
      items: { 'account 0': 'Rent', 'contact 1': 'Alice' },
    });
  });

  test('stop on one device', async () => {
    await now(device.service.startSync({}));
    await now(other.service.startSync({}));
    await now(device.service.stopSync({ isEverywhere: false }));
    expect((await services(device))?.syncedAt).toBeNull();
    await change(other, 'renameAccount', { address: ME, name: 'Rent' });
    await sync(device);
    expect(await names(device)).toEqual(['Account 1']);
  });

  test('stop everywhere, and nothing brings them back', async () => {
    await now(device.service.startSync({}));
    await now(other.service.startSync({}));
    await now(device.service.stopSync({ isEverywhere: true }));
    expect(server.metadata.size).toBe(0);
    expect(await codeOf(sync(other))).toBe('services-signed-out');
    expect((await services(other))?.syncedAt).toBeNull();

    // The same for a device that comes back after a long time.
    await now(device.service.startSync({}));
    await now(other.service.startSync({}));
    await now(device.service.stopSync({ isEverywhere: true }));
    other.world.clock.now += 31 * DAY;
    await other.service.unlock({ password: 'another long password' });
    expect(await codeOf(sync(other))).toBe('services-signed-out');
    expect(server.metadata.size).toBe(0);
    expect((await services(other))?.syncedAt).toBeNull();
  });

  test('need a recovery phrase', async () => {
    const third = newDevice();
    await third.service.importPrivateKey({ privateKey: '46'.repeat(32), password: PASSWORD });
    await connect(third);
    expect(await codeOf(now(third.service.startSync({})))).toBe('phrase-missing');
  });
});
