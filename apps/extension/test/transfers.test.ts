// @vitest-environment node
import type { Token } from '@kiwi-wallet/blockchain-sdk';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { type InTurn, type Later, takeTurns } from '../src/background/requests.ts';
import { createWalletService, type WalletService } from '../src/background/service.ts';
import { fakeInternet } from './fake-internet.ts';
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
const ETHER = 10n ** 18n;
const MINUTE = 60_000;
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const NEW: Token = {
  address: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
  symbol: 'NEW',
  name: 'New token',
  decimals: 6,
};

let world: ReturnType<typeof memoryStorage>;
let internet: ReturnType<typeof fakeInternet>;
let service: WalletService;

const restart = () => {
  service = createWalletService({
    storage: world.storage,
    connections: internet.connections,
    windows: fakeWindows(),
    inTurn: takeTurns(),
    now: () => world.clock.now,
  });
};
const directly: InTurn = (action) => action();
const now = async <T>(later: Promise<Later<T>>) => (await later).run(directly);

beforeEach(async () => {
  world = memoryStorage();
  internet = fakeInternet(() => world.clock.now);
  restart();
  await service.importPhrase({ phrase: PHRASE, password: PASSWORD });
  chain().give(ME, 5n * ETHER);
  chain().give(ALICE, ETHER);
});

const chain = () => internet.chain(1);
const prepare = (to = ALICE, amount = '1.5', token = '') =>
  now(service.prepareTransfer({ to, token, amount }));
const send = async (...wish: Parameters<typeof prepare>) =>
  now(service.approve({ id: (await prepare(...wish)).id }));
const follow = () => now(service.followActivity({}));
const statuses = async () => (await service.getActivity({})).map(({ status }) => status);
const kinds = async (...wish: Parameters<typeof prepare>) =>
  (await prepare(...wish)).cautions.map(({ kind }) => kind);
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

describe('balances', () => {
  test('are exact, and asked only for the account in use', async () => {
    chain().addToken({ ...NEW, address: USDC, symbol: 'USDC' }, { [ME]: 1_234_567n });
    await service.addAccount({});
    await service.selectAccount({ address: ME });
    const { native, tokens } = await now(service.getBalances({}));
    expect(native).toBe('5');
    expect(tokens.find(({ token }) => token.symbol === 'USDC')?.balance).toBe('1.234567');
    expect([...chain().seen]).toEqual([ME.toLowerCase()]);
  });

  test('leave out hidden tokens', async () => {
    await service.hideToken({ address: USDC, isHidden: true });
    const { tokens } = await now(service.getBalances({}));
    expect(tokens.map(({ token }) => token.symbol)).not.toContain('USDC');
    expect((await service.getTokens({})).find(({ symbol }) => symbol === 'USDC')).toMatchObject({
      isHidden: true,
    });
  });

  test('of old Kiwi 3.0 accounts are found when the user asks', async () => {
    const [, second] = await service.previewKiwi3Accounts({ first: 1, count: 2 });
    chain().give(second?.address ?? '', ETHER / 2n);
    expect(await now(service.findKiwi3Money({ first: 1, count: 2 }))).toEqual(['0', '0.5']);
  });
});

describe('a token', () => {
  test('is described by its contract, not by whoever adds it', async () => {
    chain().addToken(NEW, { [ME]: 5_000_000n });
    expect(await now(service.lookUpToken({ address: NEW.address }))).toEqual({
      ...NEW,
      isVerified: false,
      isHidden: false,
      imitates: null,
    });
    await now(service.addToken({ address: NEW.address.toLowerCase() }));
    const { tokens } = await now(service.getBalances({}));
    expect(tokens.at(-1)).toMatchObject({ token: { symbol: 'NEW' }, balance: '5' });
    expect(await kinds(ALICE, '1', NEW.address)).toContain('unverified');
  });

  test('that uses the name of another one is called out', async () => {
    chain().addToken({ ...NEW, symbol: 'USDC' }, { [ME]: 5_000_000n });
    expect((await now(service.lookUpToken({ address: NEW.address }))).imitates).toBe('USDC');
    await now(service.addToken({ address: NEW.address }));
    expect((await prepare(ALICE, '1', NEW.address)).cautions).toContainEqual({
      kind: 'imitation',
      isDangerous: true,
      of: 'USDC',
    });
  });
});

describe('a transfer', () => {
  test('is shown, approved, sent and followed until it is confirmed', async () => {
    const review = await prepare();
    expect(review).toMatchObject({
      kind: 'send',
      chainId: 1,
      from: ME,
      recipient: ALICE,
      token: null,
      amount: '1.5',
      symbol: 'ETH',
      fee: '0.000021',
      highestFee: '0.000042',
    });
    expect(chain().waiting()).toEqual([]);

    const hash = await now(service.approve({ id: review.id }));
    expect(chain().waiting()).toEqual([hash]);
    await follow();
    expect(await statuses()).toEqual(['pending']);

    chain().mine(3);
    expect(await follow()).toBe(1004);
    expect((await service.getActivity({}))[0]).toMatchObject({
      hash,
      status: 'confirmed',
      block: 1001,
      amount: '1.5',
      fee: '0.000021',
      recipient: ALICE,
    });
    expect(chain().balance(ALICE)).toBe((5n * ETHER) / 2n);
  });

  test('of a token moves the token', async () => {
    chain().addToken({ ...NEW, address: USDC, symbol: 'USDC' }, { [ME]: 5_000_000n });
    const review = await prepare(ALICE, 'all', USDC);
    expect(review).toMatchObject({ recipient: ALICE, amount: '5', symbol: 'USDC' });
    await now(service.approve({ id: review.id }));
    chain().mine();
    const { tokens } = await now(service.getBalances({}));
    expect(tokens.find(({ token }) => token.address === USDC)?.balance).toBe('0');
  });

  test('happens only once, also if a page asks again because the answer got lost', async () => {
    const { id } = await prepare();
    const hash = await now(service.approve({ id }));
    restart();
    expect(await now(service.approve({ id }))).toBe(hash);
    chain().mine();
    await follow();
    expect(await now(service.approve({ id }))).toBe(hash);
    expect(chain().waiting()).toEqual([]);
    expect(await statuses()).toEqual(['confirmed']);
  });

  test('has to be the one that was shown last', async () => {
    const first = await prepare(ALICE, '1');
    await prepare(ALICE, '2');
    expect(await codeOf(service.approve({ id: first.id }))).toBe('expired');
    expect(await statuses()).toEqual([]);
  });

  test('has to be prepared again after five minutes, or after a lock', async () => {
    const { id } = await prepare();
    world.clock.now += 5 * MINUTE;
    expect(await codeOf(service.approve({ id }))).toBe('expired');

    const next = await prepare();
    await service.lock({});
    expect(world.memory).toEqual({});
    await service.unlock({ password: PASSWORD });
    expect(await codeOf(service.approve({ id: next.id }))).toBe('expired');
  });

  test('is not signed after the user switched to another network', async () => {
    const { id } = await prepare();
    await service.selectNetwork({ chainId: 10 });
    expect(await codeOf(service.approve({ id }))).toBe('wrong-chain');
    expect(chain().waiting()).toEqual([]);
    expect(await statuses()).toEqual([]);
  });

  test('is described for its own network if the user switches meanwhile', async () => {
    const later = await service.prepareTransfer({ to: ALICE, token: '', amount: '1' });
    const review = await later.run(async (action) => {
      await service.selectNetwork({ chainId: 137 });
      return action();
    });
    expect(review).toMatchObject({ chainId: 1, symbol: 'ETH' });
  });

  test('is not kept if the wallet is locked while a server is thinking', async () => {
    const later = await service.prepareTransfer({ to: ALICE, token: '', amount: '1' });
    const running = later.run(async (action) => {
      await service.lock({});
      return action();
    });
    expect(await codeOf(running)).toBe('locked');
    expect(world.memory).toEqual({});
  });

  test('counts as sent once it is stored, whatever happens after that', async () => {
    chain().refusal.message = 'insufficient funds';
    const later = await service.approve({ id: (await prepare()).id });
    const hash = await later.run(() => Promise.reject(new Error('The wallet was locked.')));
    expect((await service.getActivity({}))[0]).toMatchObject({ hash, status: 'pending' });
  });

  test('that the network refuses costs nothing, and says why', async () => {
    chain().refusal.message = 'insufficient funds for gas * price + value';
    await send();
    expect((await service.getActivity({}))[0]).toMatchObject({
      status: 'refused',
      reason: 'funds',
    });
    // Its number is free again.
    delete chain().refusal.message;
    await send();
    expect((await service.getActivity({})).map(({ nonce }) => nonce)).toEqual([0, 0]);
  });

  test('survives a browser that stops between signing and sending', async () => {
    // The second half never runs.
    await service.approve({ id: (await prepare()).id });
    expect(chain().waiting()).toEqual([]);
    restart();
    expect(await statuses()).toEqual(['pending']);
    await follow();
    expect(chain().waiting()).toHaveLength(1);
    chain().mine();
    await follow();
    expect(await statuses()).toEqual(['confirmed']);
  });

  test('is remembered in the encrypted wallet only', async () => {
    await send();
    const disk = String(world.disk.vault).toLowerCase();
    expect(disk).not.toContain(ALICE.slice(2).toLowerCase());
    const backup = await service.getBackupFile({});
    await service.eraseWallet({});
    await service.restoreBackup({ backup, password: PASSWORD });
    expect(await statuses()).toEqual(['pending']);
  });
});

describe('a transaction that waits', () => {
  const replace = async (kind: string) => {
    const [first] = await service.getActivity({});
    const review = await now(service.prepareReplacement({ hash: first?.hash ?? '', kind }));
    return { review, hash: await now(service.approve({ id: review.id })) };
  };

  test('can be made faster, and only one of the two happens', async () => {
    const old = await send();
    const { review, hash } = await replace('speed-up');
    expect(review).toMatchObject({ kind: 'speed-up', recipient: ALICE, amount: '1.5' });
    expect(Number(review.highestFee)).toBeGreaterThan(0.000042 * 1.1);
    expect(chain().waiting()).toEqual([hash]);

    // The network has forgotten the old one. It must not be sent again.
    await follow();
    expect(chain().waiting()).toEqual([hash]);
    expect(await statuses()).toEqual(['pending', 'pending']);

    chain().mine();
    await follow();
    const activity = await service.getActivity({});
    expect(activity.map((one) => [one.hash, one.status])).toEqual([
      [hash, 'confirmed'],
      [old, 'replaced'],
    ]);
    expect(chain().balance(ALICE)).toBe((5n * ETHER) / 2n);
  });

  test('can be cancelled', async () => {
    await send();
    const { review } = await replace('cancel');
    expect(review).toMatchObject({ kind: 'cancel', recipient: ME, amount: '0' });
    chain().mine();
    await follow();
    expect(await statuses()).toEqual(['confirmed', 'replaced']);
    expect((await service.getActivity({}))[0]?.kind).toBe('cancel');
    expect(chain().balance(ALICE)).toBe(ETHER);
  });

  test('cannot be changed once it is through', async () => {
    const hash = await send();
    chain().mine();
    // Also before Kiwi has noticed.
    const attempt = (kind: string) => now(service.prepareReplacement({ hash, kind }));
    expect(await codeOf(attempt('cancel'))).toBe('already-done');
    await follow();
    expect(await codeOf(attempt('cancel'))).toBe('already-done');
    expect(await codeOf(attempt('something else'))).toBe('bad-request');
  });

  test('is sent again if the network loses it', async () => {
    const hash = await send();
    chain().forget();
    await follow();
    expect(chain().waiting()).toEqual([hash]);
  });

  test('does not stop the next one', async () => {
    await send();
    await send(ALICE, '0.5');
    expect((await service.getActivity({})).map(({ nonce }) => nonce)).toEqual([1, 0]);
    chain().mine();
    await follow();
    expect(await statuses()).toEqual(['confirmed', 'confirmed']);
  });
});

describe('before a transfer, the user is told', () => {
  test('that a recipient is new, until something has arrived there', async () => {
    expect(await kinds()).toEqual(['first-time']);
    await send();
    expect(await kinds()).toEqual(['first-time']);
    chain().mine();
    await follow();
    expect(await kinds()).toEqual([]);
  });

  test('that an address only looks like one they know', async () => {
    await send();
    chain().mine();
    await follow();
    const lookalike = `${ALICE.slice(0, 6).toLowerCase()}${'0'.repeat(32)}${ALICE.slice(-4).toLowerCase()}`;
    chain().give(lookalike, 1n);
    const { cautions } = await prepare(lookalike);
    expect(cautions).toEqual([{ kind: 'lookalike', isDangerous: true, of: ALICE }]);
  });

  test('that a recipient is the contract of a token', async () => {
    chain().addToken({ ...NEW, address: USDC, symbol: 'USDC' }, { [ME]: 5_000_000n });
    expect(await kinds(USDC, '1', USDC)).toEqual(['token-contract', 'contract']);
  });

  test('that nobody has used an address on this network', async () => {
    expect(await kinds(SECOND)).toEqual(['first-time', 'unused']);
  });

  test('nothing about their own accounts', async () => {
    await service.addAccount({});
    await service.selectAccount({ address: ME });
    chain().give(SECOND, 1n);
    expect(await kinds(SECOND)).toEqual([]);
  });

  test('that the fee is higher than the amount', async () => {
    expect(await kinds(ALICE, '0.00001')).toContain('high-fee');
  });

  test('that a fee is far higher than usual, because a server may lie about it', async () => {
    chain().addToken({ ...NEW, address: USDC, symbol: 'USDC' }, { [ME]: 5_000_000n });
    const hash = await send();
    const danger = { kind: 'unusual-fee', isDangerous: true };
    chain().answers['eth_maxPriorityFeePerGas'] = '0xe8d4a51000'; // 1000 gwei
    expect((await prepare()).cautions).toContainEqual(danger);
    expect((await prepare(ALICE, '1', USDC)).cautions).toContainEqual(danger);
    for (const kind of ['speed-up', 'cancel']) {
      const { cautions } = await now(service.prepareReplacement({ hash, kind }));
      expect(cautions).toEqual([danger]);
    }
  });
});

test.each([
  ['too much', ALICE, '6', 'not-enough'],
  ['everything without the fee', ALICE, '5', 'not-enough-for-fee'],
  ['a broken amount', ALICE, '1,5', 'amount'],
  ['a broken address', ALICE.toLowerCase().replace('3c44cd', '3C44cd'), '1', 'recipient'],
])('%s is refused before anything is prepared', async (_, to, amount, code) => {
  expect(await codeOf(prepare(to, amount))).toBe(code);
  expect(world.memory.draft).toBeUndefined();
});
