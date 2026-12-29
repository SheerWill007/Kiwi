import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { beforeAll, describe, expect, test, vi } from 'vitest';

import * as api from '../src/index.ts';
import type { OpenWallet, WalletView } from '../src/index.ts';
import type { KdfSettings } from '../src/vault/kdf.ts';
import { createVault, readVault } from '../src/vault/vault.ts';
import { type Contents, decodeContents, encodeContents } from '../src/wallet/contents.ts';
import { errorCode, rejectionCode } from './errors.ts';
import foundry from './vectors/foundry.json' with { type: 'json' };

// The real password hashing is slow on purpose. vault.test.ts and wallet-file.test.ts use it.
vi.mock('../src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (password: string, { salt }: KdfSettings) =>
    sha256(concatBytes(utf8ToBytes(password), salt)),
}));

const PASSWORD = 'a long enough password';
const PHRASE = foundry.accounts[0]?.phrase ?? '';
const KEY = foundry.privateKey;
const [FIRST = '', SECOND = '', THIRD = ''] = foundry.accounts.map(({ address }) => address);

const names = ({ accounts }: WalletView) => accounts.map(({ name }) => name);
const addresses = ({ accounts }: WalletView) => accounts.map(({ address }) => address);

let wallet: OpenWallet;

beforeAll(async () => {
  wallet = await api.importPhrase(PASSWORD, PHRASE);
});

test('the package offers wallets, not keys', () => {
  expect(Object.keys(api).sort()).toEqual([
    'AUTO_LOCK_MINUTES',
    'MAX_ACCOUNTS',
    'MAX_NAME_LENGTH',
    'MIN_PASSWORD_LENGTH',
    'WalletError',
    'addAccount',
    'addImportedAccount',
    'addKiwi3Accounts',
    'changeWalletPassword',
    'confirmBackup',
    'createWallet',
    'importPhrase',
    'importPrivateKey',
    'openFromSync',
    'previewKiwi3Accounts',
    'readTypedData',
    'renameAccount',
    'revealPhrase',
    'revealPrivateKey',
    'saveSettings',
    'sealForSync',
    'selectAccount',
    'setAutoLock',
    'signForSync',
    'signMessage',
    'signTransaction',
    'signTypedData',
    'syncAddress',
    'takeOverNames',
    'unlockWallet',
    'viewWallet',
  ]);
});

describe('a new wallet', () => {
  test('has one account, and a phrase that is not backed up yet', async () => {
    const { wallet: created, words } = await api.createWallet(PASSWORD);
    const view = await api.viewWallet(created);
    expect(words).toHaveLength(12);
    expect(view).toEqual({
      accounts: [{ name: 'Account 1', kind: 'phrase', number: 0, address: view.selected }],
      selected: view.selected,
      hasPhrase: true,
      backedUp: false,
      autoLockMinutes: 15,
      settings: {},
    });
    // The words really lead to this account.
    const again = await api.importPhrase(PASSWORD, words.join(' '));
    expect((await api.viewWallet(again)).selected).toBe(view.selected);
  });

  test('needs a password of 12 characters, however it starts', async () => {
    const short = 'only eleven';
    expect(await rejectionCode(api.createWallet(short))).toBe('password-too-short');
    expect(await rejectionCode(api.importPhrase(short, PHRASE))).toBe('password-too-short');
    expect(await rejectionCode(api.importPrivateKey(short, KEY))).toBe('password-too-short');
    expect(await rejectionCode(api.changeWalletPassword(wallet.vault, PASSWORD, short))).toBe(
      'password-too-short',
    );
  });
});

describe('importing', () => {
  test('a phrase opens the account other wallets show first', async () => {
    const view = await api.viewWallet(wallet);
    expect(addresses(view)).toEqual([FIRST]);
    expect(view).toMatchObject({ hasPhrase: true, backedUp: true });
  });

  test('a private key makes a wallet without a phrase', async () => {
    const imported = await api.importPrivateKey(PASSWORD, KEY);
    const view = await api.viewWallet(imported);
    expect(view.accounts).toEqual([
      { name: 'Imported account 1', kind: 'imported', number: null, address: foundry.address },
    ]);
    expect(view.hasPhrase).toBe(false);
    // One after the other. If all of them ran at once, one could fail before anybody waits for it.
    for (const action of [
      () => api.addAccount(imported),
      () => api.previewKiwi3Accounts(imported, 1, 10),
      () => api.addKiwi3Accounts(imported, [1]),
      () => api.confirmBackup(imported, []),
      () => api.revealPhrase(imported.vault, PASSWORD),
    ]) {
      expect(await rejectionCode(action())).toBe('phrase-missing');
    }
  });

  test('refuses wrong input before it asks for work', async () => {
    expect(await rejectionCode(api.importPhrase(PASSWORD, 'not a phrase'))).toBe('phrase-length');
    expect(await rejectionCode(api.importPrivateKey(PASSWORD, 'not a key'))).toBe('private-key');
  });
});

describe('unlocking', () => {
  test('gives the same wallet back', async () => {
    const unlocked = await api.unlockWallet(wallet.vault, PASSWORD);
    expect(await api.viewWallet(unlocked)).toEqual(await api.viewWallet(wallet));
  });

  test('needs the right password, and then the right session key', async () => {
    expect(await rejectionCode(api.unlockWallet(wallet.vault, 'another password'))).toBe(
      'wrong-password',
    );
    const other = { vault: wallet.vault, sessionKey: '00'.repeat(32) };
    expect(await rejectionCode(api.viewWallet(other))).toBe('vault-damaged');
  });

  test('refuses a wallet in which an address does not belong to its key', async () => {
    const contents: Contents = {
      entropy: '00'.repeat(16),
      backedUp: true,
      autoLockMinutes: 15,
      selected: FIRST as `0x${string}`,
      accounts: [{ kind: 'phrase', index: 0, name: 'Account 1', address: FIRST as `0x${string}` }],
      settings: {},
    };
    const { vault } = await createVault(PASSWORD, encodeContents(contents));
    expect(await rejectionCode(api.unlockWallet(vault, PASSWORD))).toBe('vault-damaged');
  });
});

describe('accounts', () => {
  test('continue where other wallets do', async () => {
    const view = await api.viewWallet(await api.addAccount(await api.addAccount(wallet)));
    expect(addresses(view)).toEqual([FIRST, SECOND, THIRD]);
    expect(names(view)).toEqual(['Account 1', 'Account 2', 'Account 3']);
    expect(view.selected).toBe(THIRD);
  });

  test('continue after the last one, even if one in between is missing', async () => {
    const full = await api.addAccount(await api.addAccount(wallet));
    const contents = decodeContents(await readVault(full.vault, hexToBytes(full.sessionKey)));
    const accounts = contents.accounts.filter(({ address }) => address !== SECOND);
    const { vault } = await createVault(PASSWORD, encodeContents({ ...contents, accounts }));
    const view = await api.viewWallet(
      await api.addAccount(await api.unlockWallet(vault, PASSWORD)),
    );
    expect(names(view)).toEqual(['Account 1', 'Account 3', 'Account 4']);
    expect(addresses(view)).toEqual([FIRST, THIRD, '0x90F79bf6EB2c4f870365E785982E1f101E93b906']);
  });

  test('can come from private keys, but only once each', async () => {
    const more = await api.addImportedAccount(wallet, KEY);
    expect(addresses(await api.viewWallet(more))).toEqual([FIRST, foundry.address]);
    expect(await rejectionCode(api.addImportedAccount(more, KEY))).toBe('account-exists');
    const own = foundry.accounts[0]?.privateKey ?? '';
    expect(await rejectionCode(api.addImportedAccount(wallet, own))).toBe('account-exists');
  });

  test('stop at a hundred', async () => {
    const many = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(await rejectionCode(api.addKiwi3Accounts(wallet, many))).toBe('account-limit');
  });

  test('take a new default name when the usual one is used', async () => {
    const renamed = await api.renameAccount(wallet, FIRST, 'account 2');
    expect(names(await api.viewWallet(await api.addAccount(renamed)))).toEqual([
      'account 2',
      'Account 3',
    ]);
  });

  test('can be selected, with or without a checksum', async () => {
    const two = await api.addAccount(wallet);
    const back = await api.selectAccount(two, FIRST.toLowerCase());
    expect((await api.viewWallet(back)).selected).toBe(FIRST);
    expect(await rejectionCode(api.selectAccount(two, THIRD))).toBe('account-missing');
  });
});

describe('accounts from Kiwi 3.0', () => {
  test('are listed by number, for the user to recognise', async () => {
    const listed = await api.previewKiwi3Accounts(wallet, 1, 10);
    expect(listed.map(({ number }) => number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const { number, address } of foundry.kiwi3.filter(({ number }) => number <= 10)) {
      expect(listed[number - 1]).toEqual({ number, address, isAdded: false });
    }
  });

  test('are added by number', async () => {
    const added = await api.addKiwi3Accounts(wallet, [2, 10]);
    const view = await api.viewWallet(added);
    expect(names(view)).toEqual(['Account 1', 'Kiwi 3.0 account 2', 'Kiwi 3.0 account 10']);
    expect(view.accounts[1]).toMatchObject({ kind: 'kiwi3', address: foundry.kiwi3[1]?.address });
    expect((await api.previewKiwi3Accounts(added, 2, 1))[0]?.isAdded).toBe(true);
    expect(await rejectionCode(api.addKiwi3Accounts(added, [2]))).toBe('account-exists');
    expect(await rejectionCode(api.addKiwi3Accounts(wallet, [3, 3]))).toBe('account-exists');
  });

  test('need a choice', async () => {
    expect(await rejectionCode(api.addKiwi3Accounts(wallet, []))).toBe('account-missing');
    expect(await rejectionCode(api.addKiwi3Accounts(wallet, [0]))).toBe('account-index');
  });
});

describe('names', () => {
  test('are tidied up', async () => {
    const renamed = await api.renameAccount(wallet, FIRST, '  Rent \n and   food 🏠 ');
    expect(names(await api.viewWallet(renamed))).toEqual(['Rent and food 🏠']);
  });

  test.each([
    ['nothing', '   '],
    ['33 characters', 'x'.repeat(33)],
    ['a character that reverses text', 'Savings\u202e'],
    ['an invisible character', 'Sav\u200bings'],
    ['a null character', 'Savings\0'],
  ])('cannot be %s', async (_, name) => {
    expect(await rejectionCode(api.renameAccount(wallet, FIRST, name))).toBe('account-name');
  });

  test('are different for every account', async () => {
    const two = await api.addAccount(wallet);
    expect(await rejectionCode(api.renameAccount(two, SECOND, 'ACCOUNT 1'))).toBe('account-name');
    // Its own name in another spelling is fine.
    expect(names(await api.viewWallet(await api.renameAccount(two, FIRST, 'ACCOUNT 1')))).toEqual([
      'ACCOUNT 1',
      'Account 2',
    ]);
  });
});

describe('proving that the phrase was written down', () => {
  const answer = (position: number, word: string) => ({ position, word });
  // The phrase is eleven times "test", then "junk".
  const right = [answer(2, 'test'), answer(7, ' Test '), answer(12, 'junk')];

  test('takes three right words', async () => {
    const { wallet: created, words } = await api.createWallet(PASSWORD);
    const answers = [1, 5, 9].map((position) => answer(position, words[position - 1] ?? ''));
    expect((await api.viewWallet(await api.confirmBackup(created, answers))).backedUp).toBe(true);
    expect(await rejectionCode(api.confirmBackup(wallet, right))).toBe('no error');
  });

  test.each([
    ['a wrong word', [...right, answer(3, 'junk')]],
    ['a position that does not exist', [...right, answer(13, 'junk')]],
    ['two words', right.slice(1)],
    ['the same word three times', [answer(2, 'test'), answer(2, 'test'), answer(2, 'test')]],
    ['nothing', []],
  ])('does not accept %s', async (_, answers) => {
    expect(await rejectionCode(api.confirmBackup(wallet, answers))).toBe('phrase-mismatch');
  });
});

describe('secrets', () => {
  test('are shown only for the password', async () => {
    const key = foundry.accounts[0]?.privateKey;
    expect((await api.revealPhrase(wallet.vault, PASSWORD)).join(' ')).toBe(PHRASE);
    expect(await api.revealPrivateKey(wallet.vault, PASSWORD, FIRST)).toBe(key);
    // The session key is no substitute.
    const attempt = wallet.sessionKey;
    expect(await rejectionCode(api.revealPhrase(wallet.vault, attempt))).toBe('wrong-password');
    expect(await rejectionCode(api.revealPrivateKey(wallet.vault, attempt, FIRST))).toBe(
      'wrong-password',
    );
  });

  test('work for every kind of account', async () => {
    const all = await api.addImportedAccount(await api.addKiwi3Accounts(wallet, [2]), KEY);
    for (const { address } of (await api.viewWallet(all)).accounts) {
      const key = await api.revealPrivateKey(all.vault, PASSWORD, address);
      const alone = await api.importPrivateKey(PASSWORD, key);
      expect((await api.viewWallet(alone)).selected).toBe(address);
    }
  });

  test('are not in what screens receive', async () => {
    const all = await api.addImportedAccount(await api.addKiwi3Accounts(wallet, [2]), KEY);
    const shown = JSON.stringify([
      await api.viewWallet(all),
      await api.previewKiwi3Accounts(all, 1, 3),
    ]);
    for (const secret of ['junk', KEY.slice(2), all.sessionKey, 'entropy', 'privateKey']) {
      expect(shown).not.toContain(secret);
    }
  });
});

describe('the password', () => {
  test('can be changed without losing anything', async () => {
    const full = await api.renameAccount(await api.addAccount(wallet), SECOND, 'Savings');
    const changed = await api.changeWalletPassword(full.vault, PASSWORD, 'a brand new password');
    expect(await api.viewWallet(changed)).toEqual(await api.viewWallet(full));
    expect(await rejectionCode(api.unlockWallet(changed.vault, PASSWORD))).toBe('wrong-password');
    const stale = { vault: changed.vault, sessionKey: full.sessionKey };
    expect(await rejectionCode(api.viewWallet(stale))).toBe('vault-damaged');
  });
});

test('settings are kept as they are, whatever else changes', async () => {
  const settings = { networks: { selected: 137, added: [{ name: 'Gnosis' }] }, other: [1, 'x'] };
  const saved = await api.saveSettings(wallet, settings);
  expect((await api.viewWallet(saved)).settings).toEqual(settings);
  // They are encrypted like everything else.
  expect(saved.vault).not.toContain('Gnosis');
  const later = await api.changeWalletPassword(
    (await api.addAccount(saved)).vault,
    PASSWORD,
    'a brand new password',
  );
  expect((await api.viewWallet(later)).settings).toEqual(settings);
});

test('the auto-lock time is one of the choices', async () => {
  expect((await api.viewWallet(await api.setAutoLock(wallet, 60))).autoLockMinutes).toBe(60);
  for (const minutes of [0, -5, 7, 1e9, Number.NaN]) {
    await expect(api.setAutoLock(wallet, minutes)).rejects.toThrow(RangeError);
  }
});

describe('signing', () => {
  const amounts = ['gas', 'value', 'gasPrice', 'maxFeePerGas', 'maxPriorityFeePerGas'];
  let signing: OpenWallet;

  beforeAll(async () => {
    signing = await api.addImportedAccount(wallet, KEY);
  });

  test('uses the account that is named, not the selected one', async () => {
    const back = await api.selectAccount(signing, FIRST);
    for (const { message, signature } of foundry.messages) {
      const bytes = Uint8Array.from(Buffer.from(message.slice(2), 'hex'));
      expect(await api.signMessage(back, foundry.address, bytes)).toBe(signature);
    }
    for (const { transaction, raw } of foundry.transactions.slice(0, 4)) {
      const typed = Object.fromEntries(
        Object.entries(transaction).map(([name, value]) => [
          name,
          amounts.includes(name) ? BigInt(value as string) : value,
        ]),
      ) as unknown as Parameters<typeof api.signTransaction>[1];
      expect((await api.signTransaction(back, typed, transaction.chainId)).raw).toBe(raw);
    }
    const [example] = foundry.typedData;
    const data = example?.data as unknown as api.TypedData;
    expect(await api.signTypedData(back, foundry.address, data, 1)).toBe(example?.signature);
  });

  test('refuses accounts that are not in the wallet', async () => {
    const unknown = api.signMessage(wallet, foundry.address, new Uint8Array());
    expect(await rejectionCode(unknown)).toBe('account-missing');
  });
});

describe('what the vault holds', () => {
  const account = { kind: 'phrase', index: 0, name: 'Account 1', address: FIRST };
  const valid = {
    version: 2,
    entropy: '00'.repeat(16),
    backedUp: true,
    autoLockMinutes: 15,
    selected: FIRST,
    accounts: [account],
    settings: { networks: { selected: 1 } },
  };
  const decode = (value: unknown) =>
    decodeContents(new TextEncoder().encode(JSON.stringify(value)));

  test('reads back what it wrote', () => {
    const contents = decode(valid);
    expect(decodeContents(encodeContents(contents))).toEqual(contents);
  });

  test('accepts version 1, which had no settings', () => {
    expect(decode({ ...valid, version: 1, settings: undefined }).settings).toEqual({});
  });

  test('says when it needs a newer Kiwi', () => {
    expect(errorCode(() => decode({ ...valid, version: 3 }))).toBe('vault-version');
  });

  test.each([
    ['nothing', null],
    ['no accounts', { ...valid, accounts: [] }],
    ['no settings', { ...valid, settings: undefined }],
    ['settings that are text', { ...valid, settings: 'dark' }],
    ['a phrase account without a phrase', { ...valid, entropy: null }],
    ['a selected account that is missing', { ...valid, selected: SECOND }],
    ['an odd auto-lock time', { ...valid, autoLockMinutes: 1e6 }],
    ['entropy that is not hexadecimal', { ...valid, entropy: 'xx' }],
    ['a yes that is text', { ...valid, backedUp: 'yes' }],
    ['an account without a name', { ...valid, accounts: [{ ...account, name: undefined }] }],
    ['an account with a broken address', { ...valid, accounts: [{ ...account, address: '0x1' }] }],
    ['an account of an unknown kind', { ...valid, accounts: [{ ...account, kind: 'other' }] }],
    [
      'an imported account without a key',
      { ...valid, accounts: [{ ...account, kind: 'imported' }] },
    ],
  ])('refuses %s', (_, value) => {
    expect(errorCode(() => decode(value))).toBe('vault-damaged');
  });
});
