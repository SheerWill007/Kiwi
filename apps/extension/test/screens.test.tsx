import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { refresh, useWallet } from '../src/app/wallet.ts';
import {
  button,
  FIRST,
  field,
  heading,
  KEY,
  KIWI3_SECOND,
  link,
  openBrowser,
  PASSWORD,
  PHRASE,
  shows,
} from './open-app.tsx';

vi.mock('../../../packages/wallet-core/src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (await import('./fast-key.ts')).fastKey,
}));

let browser: ReturnType<typeof openBrowser>;

beforeEach(() => {
  browser = openBrowser();
});
afterEach(async () => {
  vi.useRealTimers();
  await browser.finish();
  cleanup();
  vi.unstubAllGlobals();
});

const importWallet = () => browser.service.importPhrase({ phrase: PHRASE, password: PASSWORD });

async function fillNewPassword(user: UserEvent, password = PASSWORD, repeat = password) {
  await user.type(field('New password'), password);
  await user.type(field('Same password again'), repeat);
}

/** This happens a moment after the page has changed. */
const forgetsWords = () =>
  waitFor(() => {
    expect(useWallet.getState().words).toBeUndefined();
  });

describe('without a wallet', () => {
  test('starts with a warning and two ways in', async () => {
    await browser.open();
    expect(heading()).toBe('A wallet only you can open');
    expect(screen.getByRole('note').textContent).toContain('nobody has audited');
    expect(link('Create a wallet')).toBeDefined();
    expect(link('I already have one')).toBeDefined();
  });

  test('leaves the popup for anything that takes a while', async () => {
    await browser.open('/', 'popup');
    for (const [name, path] of [
      ['Create a wallet', '/create'],
      ['I already have one', '/import'],
    ] as const) {
      expect(link(name).getAttribute('href')).toBe(`wallet.html#${path}`);
      expect(link(name).getAttribute('target')).toBe('_blank');
    }
  });

  test('offers nothing that needs a wallet', async () => {
    for (const path of ['/settings', '/backup', '/accounts/1', '/nonsense']) {
      await browser.open(path);
      await shows('A wallet only you can open');
      expect(screen.queryByRole('button', { name: 'Lock' })).toBeNull();
      cleanup();
    }
  });
});

describe('creating a wallet', () => {
  test('goes through password, words and check', async () => {
    const { user } = await browser.open('/create');
    await fillNewPassword(user);
    await user.click(button('Create wallet'));
    await shows('Write down these 12 words');

    // The words appear only when asked for.
    expect(screen.queryByRole('list', { name: 'Recovery phrase' })).toBeNull();
    await user.click(button('Show the 12 words'));
    const list = screen.getByRole('list', { name: 'Recovery phrase' });
    const words = within(list)
      .getAllByRole('listitem')
      .map((item) => item.lastChild?.textContent ?? '');
    expect(words).toHaveLength(12);

    await user.click(link('I wrote them down'));
    await shows('Check your copy');
    const asked = screen.getAllByRole('textbox');
    expect(asked).toHaveLength(3);
    for (const input of asked) {
      const position = Number(/word-(\d+)/.exec(input.getAttribute('name') ?? '')?.[1]);
      await user.type(input, words[position - 1] ?? '');
    }
    // Three words, and the ring is full.
    expect(useWallet.getState().lit).toBe(12);
    await user.click(button('Check'));
    await shows('Home');
    expect(screen.queryByText(/isn’t written down/)).toBeNull();
    // A moment after the start page appears.
    await waitFor(() => {
      expect(useWallet.getState()).toMatchObject({ words: undefined, lit: 0 });
    });
  });

  test('refuses a short password and one that was mistyped, next to the field', async () => {
    const { user } = await browser.open('/create');
    await fillNewPassword(user, 'too short');
    await user.click(button('Create wallet'));
    await screen.findByText('Use at least 12 characters.');
    expect(document.activeElement).toBe(field('New password'));

    await user.clear(field('New password'));
    await user.type(field('New password'), PASSWORD);
    await user.click(button('Create wallet'));
    await screen.findByText('The two passwords are not the same.');
    expect(document.activeElement).toBe(field('Same password again'));
    expect(field('Same password again').getAttribute('aria-invalid')).toBe('true');
    expect(browser.disk).toEqual({});
  });

  test('says which word is wrong', async () => {
    const { user } = await browser.open('/create');
    await fillNewPassword(user);
    await user.click(button('Create wallet'));
    await shows('Write down these 12 words');
    await user.click(link('I wrote them down'));
    for (const input of await screen.findAllByRole('textbox')) await user.type(input, 'nonsense');
    await user.click(button('Check'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Word \d+ is not right\.$/);
  });

  test('can be finished later, and Kiwi reminds the user', async () => {
    const { user } = await browser.open('/create');
    await fillNewPassword(user);
    await user.click(button('Create wallet'));
    await shows('Write down these 12 words');
    await user.click(link('Do this later'));
    await shows('Home');
    expect(screen.getByRole('note').textContent).toContain('If you lose this device');
    await forgetsWords();

    // From here the password is needed to see the words again.
    await user.click(link('Write it down now'));
    await shows('Back up your recovery phrase');
    await user.type(field('Password'), PASSWORD);
    await user.click(button('Continue'));
    await shows('Write down these 12 words');
  });
});

describe('importing', () => {
  test('a recovery phrase', async () => {
    const { user } = await browser.open('/import');
    await user.click(link(/^A recovery phrase/));
    await user.type(field('Recovery phrase'), PHRASE.replace('junk', 'junky'));
    await fillNewPassword(user);
    await user.click(button('Import wallet'));
    await screen.findByText('Word 12 is not a recovery phrase word.');
    expect(document.activeElement).toBe(field('Recovery phrase'));

    await user.clear(field('Recovery phrase'));
    await user.type(field('Recovery phrase'), PHRASE);
    await user.click(button('Import wallet'));
    await shows('Home');
    expect(link(/^Account 1/).textContent).toContain('0xf39Fd6…b92266');
  });

  test('a phrase from Kiwi 3.0, whose account Kiwi finds by its money', async () => {
    await importWallet();
    const [account] = await browser.service.previewKiwi3Accounts({ first: 12, count: 1 });
    browser.internet.chain(1).give(account?.address ?? '', 5n * 10n ** 17n);
    const { user } = await browser.open('/accounts/add/kiwi3');
    await user.click(button('Find the one with money'));
    const found = await screen.findByRole('checkbox', { name: /^Ethereum 12, 0.5 ETH/ });
    expect(found.getAttribute('aria-checked')).toBe('true');
    await user.click(button('Add to my wallet'));
    await shows('Home');
    expect(link(/^Kiwi 3\.0 account 12/)).toBeDefined();
  });

  test('a phrase from Kiwi 3.0 without any money', async () => {
    await importWallet();
    const { user } = await browser.open('/accounts/add/kiwi3');
    await user.click(button('Find the one with money'));
    await screen.findByText(/first 20 accounts hold no ETH/);
  });

  test('a phrase from Kiwi 3.0, whose account has a number', async () => {
    const { user } = await browser.open('/import/phrase');
    await user.type(field('Recovery phrase'), PHRASE);
    await user.click(screen.getByRole('checkbox'));
    await fillNewPassword(user);
    await user.click(button('Import wallet'));
    await shows('Find your Kiwi 3.0 account');

    expect(await screen.findAllByRole('checkbox')).toHaveLength(5);
    await user.click(button('Show more numbers'));
    await waitFor(() => {
      expect(screen.getAllByRole('checkbox')).toHaveLength(10);
    });
    await user.click(screen.getByRole('checkbox', { name: /^Ethereum 2/ }));
    await user.click(button('Add to my wallet'));
    await shows('Home');
    await user.click(link(/^Kiwi 3\.0 account 2/));
    await user.click(link('About Kiwi 3.0 account 2'));
    await shows('Kiwi 3.0 account 2');
    expect(document.querySelector('main')?.textContent).toContain(KIWI3_SECOND);
  });

  test('a private key, which has no phrase to back up', async () => {
    const { user } = await browser.open('/import/key');
    await user.type(field('Private key'), `0x${KEY}`);
    await fillNewPassword(user);
    await user.click(button('Import account'));
    await shows('Home');
    expect(screen.queryByRole('note')).toBeNull();

    await user.click(link(/^Imported account 1/));
    await user.click(link('Add an account'));
    await shows('Add an account');
    expect(screen.queryByRole('button', { name: 'Add the next account' })).toBeNull();
    expect(screen.queryByRole('link', { name: /Kiwi 3\.0/ })).toBeNull();
    await user.click(link('Settings'));
    expect(screen.queryByRole('link', { name: /recovery phrase/ })).toBeNull();
  });

  test('a backup file', async () => {
    await importWallet();
    const backup = await browser.service.getBackupFile({});
    await browser.service.eraseWallet({});

    const { user } = await browser.open('/import/backup');
    await user.click(button('Open backup'));
    await screen.findByText('Choose the file first.');

    await user.upload(field('Backup file'), new File(['{}'], 'other.json'));
    await user.type(field('Password of this backup'), PASSWORD);
    await user.click(button('Open backup'));
    await screen.findByText('This is not a Kiwi vault.');

    await user.upload(field('Backup file'), new File([backup], 'kiwi-backup.json'));
    await user.click(button('Open backup'));
    await shows('Home');
    expect(link(/^Account 1/)).toBeDefined();
  });
});

describe('locked', () => {
  beforeEach(async () => {
    await importWallet();
    await browser.service.lock({});
  });

  test('opens with the password, and returns to the same screen', async () => {
    const { user } = await browser.open('/settings');
    expect(heading()).toBe('Unlock Kiwi');
    await user.type(field('Password'), 'not the password{Enter}');
    await screen.findByText('Wrong password.');
    expect(document.activeElement).toBe(field('Password'));

    await user.clear(field('Password'));
    await user.type(field('Password'), `${PASSWORD}{Enter}`);
    await shows('Settings');
  });

  test('can be erased by someone who forgot the password, but not by accident', async () => {
    const { user } = await browser.open();
    await user.click(link('I forgot my password'));
    await shows('Nobody can reset your password');
    await user.click(button('Erase this wallet'));
    await screen.findByText('Type the word erase.');
    expect(browser.disk.vault).toBeDefined();

    await user.type(field('Type “erase” to confirm'), 'Erase');
    await user.click(button('Erase this wallet'));
    await shows('A wallet only you can open');
    expect(browser.disk).toEqual({});
  });
});

describe('accounts', () => {
  beforeEach(importWallet);

  test('can be added and renamed', async () => {
    const { user } = await browser.open('/accounts');
    await user.click(link('Add an account'));
    await user.click(button('Add the next account'));
    await shows('Home');
    await user.click(link(/^Account 2/));
    await user.click(link('About Account 2'));
    await shows('Account 2');

    await user.clear(field('Name'));
    await user.type(field('Name'), 'account 1');
    await user.click(button('Save name'));
    await screen.findByText('Another account already has this name.');

    await user.clear(field('Name'));
    await user.type(field('Name'), 'Savings');
    await user.click(button('Save name'));
    await shows('Savings');
  });

  test('can come from a private key, but only once', async () => {
    const { user } = await browser.open('/accounts/add/key');
    await user.type(field('Private key'), KEY);
    await user.click(button('Import account'));
    await shows('Home');
    cleanup();

    const again = await browser.open('/accounts/add/key');
    await again.user.type(field('Private key'), KEY);
    await again.user.click(button('Import account'));
    await screen.findByText('This account is already in your wallet.');
  });

  test('show the whole address, in groups that copy as one', async () => {
    const { user } = await browser.open('/accounts/1');
    expect(document.querySelector('main')?.textContent).toContain(FIRST);
    await user.click(button('Copy address'));
    await screen.findByText('Copied');
    expect(await navigator.clipboard.readText()).toBe(FIRST);
  });

  test.each(['0', '2', '1.5', '-1', 'constructor', FIRST])(
    'are not found at position %s, so the list is shown',
    async (position) => {
      await browser.open(`/accounts/${position}`);
      await shows('Accounts');
    },
  );
});

describe('when the browser stops the service worker before it answers', () => {
  test('Kiwi asks again, unless that would do something twice', async () => {
    await browser.service.importPhrase({ phrase: PHRASE, password: PASSWORD });
    const { user } = await browser.open('/accounts/add');
    browser.loseAnswer('addAccount');
    browser.loseAnswer('getState');
    await user.click(button('Add the next account'));
    await screen.findByText('Kiwi did not answer. Please try again.');
    await user.click(link('Back'));
    // It was added after all, and only once.
    expect(await screen.findAllByRole('button', { name: /^Account \d/ })).toHaveLength(2);
  });
});

describe('secrets', () => {
  beforeEach(importWallet);

  test('a private key needs the password, and disappears after a minute', async () => {
    const { user } = await browser.open('/accounts/1/key');
    await user.type(field('Password'), 'not the password{Enter}');
    await screen.findByText('Wrong password.');
    await user.clear(field('Password'));

    vi.useFakeTimers({ shouldAdvanceTime: true });
    await user.type(field('Password'), `${PASSWORD}{Enter}`);
    await screen.findByRole('button', { name: 'Copy key' });
    expect(document.querySelector('main')?.textContent).toMatch(/0x[0-9a-f]{64}/);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(document.querySelector('main')?.textContent).not.toMatch(/0x[0-9a-f]{64}/);
    expect(field('Password').value).toBe('');
  });

  test('the phrase needs the password, and is forgotten when the user leaves', async () => {
    const { user } = await browser.open('/settings/phrase');
    await user.type(field('Password'), `${PASSWORD}{Enter}`);
    await user.click(await screen.findByRole('button', { name: 'Show the 12 words' }));
    expect(screen.getByText('junk')).toBeDefined();
    await user.click(link('Back'));
    await shows('Settings');
    await forgetsWords();
  });

  test('locking takes them off the screen', async () => {
    const { user } = await browser.open('/settings/phrase');
    await user.type(field('Password'), `${PASSWORD}{Enter}`);
    await user.click(await screen.findByRole('button', { name: 'Show the 12 words' }));
    // The auto-lock, or another window.
    await act(() => browser.service.lock({}));
    await shows('Unlock Kiwi');
    expect(screen.queryByText('junk')).toBeNull();
    await forgetsWords();
  });
});

describe('settings', () => {
  beforeEach(importWallet);

  test('set the auto-lock', async () => {
    const { user } = await browser.open('/settings');
    await user.selectOptions(screen.getByLabelText('Lock after'), '5 minutes');
    await waitFor(() => {
      expect(browser.memory.session?.autoLockMinutes).toBe(5);
    });
  });

  test('change the password', async () => {
    const { user } = await browser.open('/settings/password');
    await user.type(field('Current password'), 'not the password');
    await fillNewPassword(user, 'another long password');
    await user.click(button('Change password'));
    await screen.findByText('Wrong password.');
    expect(document.activeElement).toBe(field('Current password'));

    await user.clear(field('Current password'));
    await user.type(field('Current password'), PASSWORD);
    await user.click(button('Change password'));
    await shows('Settings');
    await expect(browser.service.revealPhrase({ password: PASSWORD })).rejects.toThrow();
    await expect(
      browser.service.revealPhrase({ password: 'another long password' }),
    ).resolves.toHaveLength(12);
  });

  test('save a backup file that opens again', async () => {
    const saved: Blob[] = [];
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = (blob: Blob) => `blob:${String(saved.push(blob))}`;
        static override revokeObjectURL = () => undefined;
      },
    );
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    const { user } = await browser.open('/settings/backup');
    await user.click(button('Save the file'));
    await screen.findByText(/Look for it in your downloads/);
    expect(names[0]).toMatch(/^kiwi-backup-\d{4}-\d{2}-\d{2}\.json$/);
    expect(saved).toHaveLength(1);
  });

  test('lock right away', async () => {
    const { user } = await browser.open('/settings');
    await user.click(button('Lock'));
    await shows('Unlock Kiwi');
    expect(browser.memory).toEqual({});
  });
});

describe('networks', () => {
  beforeEach(importWallet);
  const sees = (text: RegExp | string) => screen.findByText(text);
  const connected = (name: string) =>
    screen.findByRole('link', { name: `Network: ${name}, connected` });

  test('show which one is in use, and switch', async () => {
    const { user } = await browser.open();
    await user.click(await connected('Ethereum'));
    await shows('Networks');
    expect(button(/^Ethereum/).getAttribute('aria-current')).toBe('true');
    expect(button(/^Sepolia/).textContent).toContain('SepoliaETH, chain ID 11155111');
    await user.click(button(/^Polygon/));
    await shows('Home');
    await connected('Polygon');
    expect(browser.internet.asked.at(-1)).toBe('polygon-bor-rpc.publicnode.com eth_blockNumber');
  });

  test('say when they cannot be reached, and try again', async () => {
    browser.internet.disconnect();
    const { user } = await browser.open();
    await sees(/can’t reach Ethereum right now/);
    screen.getByRole('link', { name: 'Network: Ethereum, not connected' });
    browser.internet.add('https://eth.drpc.org/', 1);
    await user.click(button('Try again'));
    await connected('Ethereum');
    expect(screen.queryByText(/can’t reach/)).toBeNull();
  });

  test('explain what is wrong with a server', async () => {
    browser.internet.add('https://ethereum-rpc.publicnode.com/', 56);
    browser.internet.remove('https://eth.drpc.org/');
    const { user } = await browser.open();
    await user.click(await screen.findByRole('link', { name: 'See what is wrong' }));
    await shows('Ethereum');
    await sees('Is on chain ID 56, so Kiwi won’t use it');
    await sees('Does not answer');
    await sees('No server can say');
  });

  test('tell what a transfer costs, and who sees what', async () => {
    const { user } = await browser.open('/networks');
    await user.click(link('About Optimism'));
    await shows('Optimism');
    await sees('About 0.000021 ETH now');
    expect(await screen.findAllByText('Works, latest block 1,000')).toHaveLength(2);
    await sees(/can see your IP address and which accounts/);
    await user.click(button('Use this network'));
    await connected('Optimism');
  });

  test('can be added with nothing but the address of a server', async () => {
    browser.internet.add('https://gnosis.example/my-key', 100);
    const { user } = await browser.open('/networks');
    await user.click(link('Add a network'));
    await user.type(field('Server address'), 'https://gnosis.example/my-key{Enter}');
    await shows('Name this network');
    await sees(/^gnosis\.example is on chain ID 100/);
    // The rest of the address can hold a key, and somebody may be looking.
    expect(document.body.textContent).not.toContain('my-key');

    await user.type(field('Name'), 'Ethereum');
    await user.type(field('Currency'), 'XDAI{Enter}');
    await sees('Another network already has this name.');
    expect(document.activeElement).toBe(field('Name'));
    await user.clear(field('Name'));
    await user.type(field('Name'), 'Gnosis{Enter}');
    await connected('Gnosis');

    await user.click(await connected('Gnosis'));
    await user.click(link('About Gnosis'));
    await shows('Gnosis');
    await user.click(button('Remove this network'));
    await shows('Networks');
    await connected('Ethereum');
    expect(screen.queryByText('Gnosis')).toBeNull();
  });

  test('cannot be added twice, or without a server that works', async () => {
    browser.internet.add('https://fake.example/', 1);
    const { user } = await browser.open('/networks/add');
    await user.type(field('Server address'), 'http://fake.example{Enter}');
    await sees(/Use an address that starts with https/);
    await user.clear(field('Server address'));
    await user.type(field('Server address'), 'https://nobody.example{Enter}');
    await sees(/does not answer Kiwi/);
    await user.clear(field('Server address'));
    await user.type(field('Server address'), 'https://fake.example{Enter}');
    await sees(/This server is on Ethereum, which Kiwi already has/);
    expect(document.activeElement).toBe(field('Server address'));
  });

  test('can use the user’s own server, and then no other', async () => {
    browser.internet.add('https://node.example/my-key', 10);
    browser.internet.add('https://other.example/', 56);
    const { user } = await browser.open('/networks/5');
    await user.click(link('Use my own server'));
    await shows('Your server for Optimism');
    await user.type(field('Server address'), 'https://other.example{Enter}');
    await sees('This server is on BNB Smart Chain, not on Optimism.');

    await user.clear(field('Server address'));
    await user.type(field('Server address'), 'https://node.example/my-key{Enter}');
    await shows('Optimism');
    await sees(/You chose this server, so Kiwi asks no other/);
    expect(document.body.textContent).not.toContain('my-key');
    browser.internet.asked.length = 0;
    await user.click(button('Use this network'));
    await connected('Optimism');
    expect(new Set(browser.internet.asked.map((what) => what.split(' ')[0]))).toEqual(
      new Set(['node.example']),
    );

    await user.click(await connected('Optimism'));
    await user.click(link('About Optimism'));
    await user.click(button('Go back to Kiwi’s servers'));
    await sees('optimism-rpc.publicnode.com');
  });

  test('are left alone while the wallet is locked', async () => {
    await browser.service.lock({});
    await browser.open('/networks/1');
    expect(heading()).toBe('Unlock Kiwi');
    expect(browser.internet.asked).toEqual([]);
  });
});

test('nothing about the user is in the address or the title of a page, which history keeps', async () => {
  await importWallet();
  const { user } = await browser.open('/accounts');
  await user.click(link('About Account 1'));
  await user.clear(field('Name'));
  await user.type(field('Name'), 'Zebra holiday fund');
  await user.click(button('Save name'));
  await shows('Zebra holiday fund');
  await user.click(link('Show the private key'));
  await shows('Private key of Zebra holiday fund');
  for (const kept of [document.title, window.location.href]) {
    expect(kept).not.toMatch(/zebra|0x/i);
  }
});

test('a wallet that was locked in the meantime shows the lock instead of an error', async () => {
  await importWallet();
  const { user } = await browser.open('/accounts/add');
  // Without telling the pages, as when the computer wakes up.
  browser.clock.now += 60 * 60_000;
  await user.click(button('Add the next account'));
  await shows('Unlock Kiwi');
});

test('a lock button that gets no answer does not pretend to have worked', async () => {
  await importWallet();
  const { user } = await browser.open();
  const { sendMessage } = chrome.runtime;
  chrome.runtime.sendMessage = () => Promise.reject(new Error('Receiving end does not exist'));
  await user.click(button('Lock'));
  await shows('Kiwi did not answer');
  chrome.runtime.sendMessage = sendMessage;
});

test('says so when the service worker does not answer, and tries again', async () => {
  const { user } = await browser.open();
  const { sendMessage } = chrome.runtime;
  chrome.runtime.sendMessage = () => Promise.reject(new Error('Receiving end does not exist'));
  await act(refresh);
  await shows('Kiwi did not answer');
  chrome.runtime.sendMessage = sendMessage;
  await user.click(button('Try again'));
  await shows('A wallet only you can open');
});

test('using a page keeps the wallet open, but not more often than needed', async () => {
  await importWallet();
  await browser.open();
  const touches = () => browser.requests.filter((name) => name === 'touch').length;
  for (let click = 0; click < 5; click++) fireEvent.pointerDown(document.body);
  fireEvent.keyDown(document.body, { key: 'a' });
  expect(touches()).toBe(1);
});

describe('every screen', () => {
  const EMPTY = ['/', '/create', '/import', '/import/phrase', '/import/key', '/import/backup'];
  const LOCKED = ['/', '/forgot'];
  const OPEN = [
    '/',
    '/backup',
    '/send',
    '/receive',
    '/tokens',
    '/activity',
    '/accounts',
    '/accounts/add',
    '/accounts/add/key',
    '/accounts/add/kiwi3',
    '/accounts/1',
    '/accounts/1/key',
    '/networks',
    '/networks/add',
    '/networks/2',
    '/networks/2/server',
    '/settings',
    '/settings/password',
    '/settings/phrase',
    '/settings/backup',
    '/settings/erase',
  ];
  const all = [
    ...EMPTY.map((path) => ['without a wallet', path] as const),
    ...LOCKED.map((path) => ['locked', path] as const),
    ...OPEN.map((path) => ['open', path] as const),
  ];

  test.each(all)('%s, %s: is accessible and keeps secrets to itself', async (status, path) => {
    if (status !== 'without a wallet') await importWallet();
    if (status === 'locked') await browser.service.lock({});
    const { container, user } = await browser.open(path);
    if (path.endsWith('kiwi3')) await screen.findAllByRole('checkbox');

    // The title has the focus, so that it is read out. To unlock, people want to type right away instead.
    const title = screen.getByRole('heading', { level: 1 });
    expect(document.title).toMatch(/^[^|]+ \| Kiwi Wallet$/);
    const isUnlock = heading() === 'Unlock Kiwi';
    expect(document.activeElement).toBe(isUnlock ? field('Password') : title);

    // This simulated browser cannot measure colours. packages/ui/test/contrast.test.ts does.
    const { violations } = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(violations.map(({ id, nodes }) => [id, nodes[0]?.html])).toEqual([]);

    // Chrome's enhanced spell check would send these to Google. Without "off", it would also write whatever
    // is visible to disk. The test in real Chrome looks for it there.
    for (const eye of screen.queryAllByRole('button', { name: 'Show what I typed' })) {
      await user.click(eye);
    }
    for (const input of container.querySelectorAll('input:not([type=file]), textarea')) {
      if (input.getAttribute('aria-hidden') === 'true' || input.getAttribute('name') === 'name') {
        continue;
      }
      expect(input.getAttribute('spellcheck'), input.getAttribute('name') ?? '').toBe('false');
      expect(input.getAttribute('autocomplete'), input.getAttribute('name') ?? '').toBe('off');
    }
  });
});
