// @vitest-environment node
import { createHash } from 'node:crypto';

import {
  AUTO_LOCK_MINUTES,
  MAX_ACCOUNTS,
  MAX_NAME_LENGTH,
  MIN_PASSWORD_LENGTH,
} from '@kiwi-wallet/wallet-core';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { createWalletService, type WalletService } from '../src/background/service.ts';
import { LIMITS } from '../src/protocol.ts';
import { memoryStorage } from './memory-storage.ts';

// The real password hashing is slow on purpose. wallet-core tests it, and so does the browser test.
vi.mock('../../../packages/wallet-core/src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (password: string, { salt }: { salt: Uint8Array }) =>
    new Uint8Array(createHash('sha256').update(password).update(salt).digest()),
}));

const PASSWORD = 'a long enough password';
const PHRASE = `${'test '.repeat(11)}junk`;
const FIRST = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const MINUTE = 60_000;

let world: ReturnType<typeof memoryStorage>;
let service: WalletService;

/** The browser stops the service worker whenever it likes, so tests start a new one all the time. */
const restart = () => {
  service = createWalletService(world.storage, () => world.clock.now);
};

beforeEach(() => {
  world = memoryStorage();
  restart();
});

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );
const status = async () => (await service.getState({})).status;
const start = () => service.importPhrase({ phrase: PHRASE, password: PASSWORD });

test('the hints on screen match the rules in wallet-core', () => {
  expect(LIMITS).toEqual({
    passwordLength: MIN_PASSWORD_LENGTH,
    nameLength: MAX_NAME_LENGTH,
    accounts: MAX_ACCOUNTS,
    autoLockMinutes: AUTO_LOCK_MINUTES,
  });
});

describe('from nothing to a wallet', () => {
  test('creating one opens it and returns the words', async () => {
    expect(await status()).toBe('empty');
    expect(await service.createWallet({ password: PASSWORD })).toHaveLength(12);
    expect(await service.getState({})).toMatchObject({ status: 'unlocked', backedUp: false });
  });

  test('importing works from a phrase, a key and a backup', async () => {
    await start();
    expect(await service.getState({})).toMatchObject({ selected: FIRST, backedUp: true });
    const backup = await service.getBackupFile({});

    world = memoryStorage();
    restart();
    await service.restoreBackup({ backup, password: PASSWORD });
    expect(await service.getState({})).toMatchObject({ status: 'unlocked', selected: FIRST });

    world = memoryStorage();
    restart();
    await service.importPrivateKey({ privateKey: '46'.repeat(32), password: PASSWORD });
    expect(await service.getState({})).toMatchObject({ status: 'unlocked', hasPhrase: false });
  });

  test('nothing is saved when it fails', async () => {
    expect(await codeOf(service.createWallet({ password: 'short' }))).toBe('password-too-short');
    expect(await codeOf(service.importPhrase({ phrase: 'x', password: PASSWORD }))).toBe(
      'phrase-length',
    );
    expect(await codeOf(service.restoreBackup({ backup: '{}', password: PASSWORD }))).toBe(
      'vault-unreadable',
    );
    expect(world.disk).toEqual({});
    expect(world.memory).toEqual({});
  });
});

test('an existing wallet can never be replaced, not even while it is locked', async () => {
  await start();
  const { vault } = world.disk;
  const attempts = [
    () => service.createWallet({ password: PASSWORD }),
    () => service.importPhrase({ phrase: PHRASE, password: PASSWORD }),
    () => service.importPrivateKey({ privateKey: '46'.repeat(32), password: PASSWORD }),
    () => service.restoreBackup({ backup: vault ?? '', password: PASSWORD }),
  ];
  for (const attempt of attempts) expect(await codeOf(attempt())).toBe('wallet-exists');
  await service.lock({});
  for (const attempt of attempts) expect(await codeOf(attempt())).toBe('wallet-exists');
  expect(world.disk.vault).toBe(vault);
});

describe('locking', () => {
  beforeEach(start);

  test('forgets the key and shows nothing', async () => {
    await service.lock({});
    expect(world.memory).toEqual({});
    expect(await service.getState({})).toEqual({ status: 'locked' });
  });

  test('needs the password to open again', async () => {
    await service.lock({});
    expect(await codeOf(service.unlock({ password: 'not the password' }))).toBe('wrong-password');
    expect(await status()).toBe('locked');
    await service.unlock({ password: PASSWORD });
    expect(await service.getState({})).toMatchObject({ status: 'unlocked', selected: FIRST });
  });

  test('stops everything else', async () => {
    await service.lock({});
    const address = FIRST;
    const attempts = [
      service.addAccount({}),
      service.addImportedAccount({ privateKey: '46'.repeat(32) }),
      service.previewKiwi3Accounts({ first: 1, count: 1 }),
      service.addKiwi3Accounts({ numbers: [1] }),
      service.renameAccount({ address, name: 'x' }),
      service.confirmBackup({ answers: [] }),
      service.getBackupFile({}),
      service.revealPhrase({ password: PASSWORD }),
      service.revealPrivateKey({ address, password: PASSWORD }),
      service.changePassword({ currentPassword: PASSWORD, newPassword: `${PASSWORD}!` }),
      service.setAutoLock({ minutes: 5 }),
    ];
    for (const attempt of attempts) expect(await codeOf(attempt)).toBe('locked');
  });

  test('happens by itself, even if the computer slept through the alarm', async () => {
    world.clock.now += 15 * MINUTE - 1;
    expect(await status()).toBe('unlocked');
    world.clock.now += 1;
    expect(await status()).toBe('locked');
    expect(world.memory).toEqual({});
  });

  test('happens when the clock is set back, but not when it is corrected by a little', async () => {
    world.clock.now -= 1000;
    expect(await status()).toBe('unlocked');
    world.clock.now -= 60 * MINUTE;
    expect(await status()).toBe('locked');
    expect(world.memory).toEqual({});
  });

  test('happens when the alarm goes off, without anyone asking', async () => {
    world.clock.now += 15 * MINUTE;
    await service.lockIfDue();
    expect(world.memory).toEqual({});
  });

  test('waits while the user is active, but not because a page is open', async () => {
    world.clock.now += 14 * MINUTE;
    await service.touch({});
    world.clock.now += 14 * MINUTE;
    await service.lockIfDue();
    expect(await status()).toBe('unlocked');
    // Looking at the state is not activity.
    world.clock.now += MINUTE;
    expect(await status()).toBe('locked');
    await service.touch({});
    expect(await status()).toBe('locked');
  });

  test('uses the chosen time from the moment it is chosen', async () => {
    await service.setAutoLock({ minutes: 5 });
    world.clock.now += 5 * MINUTE;
    expect(await status()).toBe('locked');
    await service.unlock({ password: PASSWORD });
    expect(world.memory.session?.autoLockMinutes).toBe(5);
  });

  test('survives a restart of the service worker', async () => {
    restart();
    expect(await status()).toBe('unlocked');
    await service.addAccount({});
    restart();
    const state = await service.getState({});
    expect(state.status === 'unlocked' && state.accounts).toHaveLength(2);
  });
});

describe('secrets', () => {
  beforeEach(start);

  test('need the password again, although the wallet is open', async () => {
    const wrong = 'not the password';
    expect(await codeOf(service.revealPhrase({ password: wrong }))).toBe('wrong-password');
    expect(await codeOf(service.revealPrivateKey({ address: FIRST, password: wrong }))).toBe(
      'wrong-password',
    );
    expect((await service.revealPhrase({ password: PASSWORD })).join(' ')).toBe(PHRASE);
    expect(await service.revealPrivateKey({ address: FIRST, password: PASSWORD })).toMatch(
      /^0x[0-9a-f]{64}$/,
    );
  });

  test('are encrypted on disk, and the state has none', async () => {
    const state = JSON.stringify(await service.getState({}));
    for (const text of [state, world.disk.vault]) {
      for (const secret of ['junk', PASSWORD, world.memory.session?.sessionKey ?? '']) {
        expect(text).not.toContain(secret);
      }
    }
    // Not even the addresses can be read from the disk.
    expect(world.disk.vault?.toLowerCase()).not.toContain(FIRST.slice(2).toLowerCase());
  });
});

describe('changing the password', () => {
  const NEXT = 'another long password';
  beforeEach(start);

  test('keeps the wallet open and locks the old password out', async () => {
    await service.changePassword({ currentPassword: PASSWORD, newPassword: NEXT });
    expect(await status()).toBe('unlocked');
    await service.lock({});
    expect(await codeOf(service.unlock({ password: PASSWORD }))).toBe('wrong-password');
    expect(await codeOf(service.unlock({ password: NEXT }))).toBe('no error');
  });

  test('is safe if the browser stops between the two writes', async () => {
    const { session } = world.memory;
    await service.changePassword({ currentPassword: PASSWORD, newPassword: NEXT });
    // The new vault was saved, but the session still has the old key.
    if (session) world.memory.session = session;
    restart();
    expect(await status()).toBe('locked');
    expect(await codeOf(service.unlock({ password: NEXT }))).toBe('no error');
  });
});

test('erasing removes the vault and the key, and makes room for another wallet', async () => {
  await start();
  await service.eraseWallet({});
  expect([world.disk, world.memory]).toEqual([{}, {}]);
  expect(await status()).toBe('empty');
  expect(await codeOf(start())).toBe('no error');
});
