// The whole wallet in real Chrome: the built extension, real password hashing, real storage. Run it with
// `pnpm test:e2e`, which builds the extension first.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { encodeFunctionData, parseAbi } from 'viem';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Anvil, startAnvil } from '../../../packages/blockchain-sdk/test/anvil.ts';
import tokens from '../../../packages/blockchain-sdk/test/contracts/test-tokens.json' with { type: 'json' };
import { type FakeServer, fakeServer } from '../../../packages/blockchain-sdk/test/fake-server.ts';
import foundry from '../../../packages/wallet-core/test/vectors/foundry.json' with { type: 'json' };
import { expectAccessible, expectNoProblems, POPUP } from './accessibility.ts';
import { Browser, type Page, waitFor } from './browser.ts';

const EXTENSION = fileURLToPath(new URL('../dist', import.meta.url));
const PASSWORD = 'plum engine velvet 42';
const NEW_PASSWORD = 'copper lantern whale 77';
const PHRASE = foundry.accounts[0]?.phrase ?? '';
const FIRST = foundry.accounts[0]?.address ?? '';

const ACCOUNT_NAME = 'Zebra holiday fund';
/** What a contract of the tests calls its items. It has to stay text. */
const NFT = 'Kiwi <b>card</b>';
const SERVER_KEY = 'walrus-server-key-4711';
/** Nobody has the key to this one, and it is only used on the node of this test. */
const RECIPIENT = '0x7777777777777777777777777777777777001234';
/** Only this computer exists. Tests must not depend on other people's servers, nor bother them. */
const OFFLINE = '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';

let browser: Browser;
let tab: Page;
let server: FakeServer;
let node: Anvil;

/** What must never reach the disk. Filled in as the tests go along. */
const secrets = new Map<string, string>([
  ['the password', PASSWORD],
  ['the new password', NEW_PASSWORD],
  // Not secret, but nobody else's business: which addresses belong to this person.
  ['an address', FIRST],
  ['an account name', ACCOUNT_NAME],
  ['the key in the address of a server', SERVER_KEY],
  ['the address of a recipient', RECIPIENT],
]);

beforeAll(async () => {
  server = await fakeServer({
    eth_chainId: '0x7a69',
    eth_blockNumber: '0x3e8',
    eth_estimateGas: '0x5208',
    eth_getBalance: '0x0',
    eth_getBlockByNumber: { baseFeePerGas: '0x3b9aca00' },
    eth_feeHistory: { baseFeePerGas: ['0x3b9aca00'], reward: [], gasUsedRatio: [] },
    eth_call: '0x',
  });
  node = await startAnvil('--chain-id', '4711');
  browser = await Browser.launch(EXTENSION, [OFFLINE]);
  tab = await browser.open('wallet.html');
});
afterAll(async () => {
  server.close();
  node.stop();
  await browser.close();
  browser.removeFolder();
});

const heading = (title: string) => tab.see('heading', title);

/** The files in which Chrome wrote this text, in either of the two ways it stores text. */
function filesWith(text: string, names = /./): string[] {
  const needles = [Buffer.from(text), Buffer.from(text, 'utf16le')];
  return readdirSync(join(browser.folder, 'profile'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && names.test(entry.name))
    .map(({ parentPath, name }) => join(parentPath, name))
    .filter((path) => {
      const bytes = readFileSync(path);
      return needles.some((needle) => bytes.includes(needle));
    });
}

/** Types a secret with the text visible, which is when a browser would be most likely to remember it. */
async function typeVisibly(page: Page, label: string, text: string) {
  await page.evaluate(
    `document.querySelectorAll('button[aria-pressed=false]').forEach((b) => b.click())`,
  );
  await page.type(label, text);
}

test('the first screens are accessible', async () => {
  await expectAccessible(browser, tab, [
    '/create',
    '/import',
    '/import/phrase',
    '/import/key',
    '/import/backup',
    '/',
  ]);
});

describe('a new wallet', () => {
  let words: string[] = [];

  test('is created, backed up and checked', async () => {
    await tab.click('link', 'Create a wallet');
    await heading('Choose a password');
    await typeVisibly(tab, 'New password', PASSWORD);
    await tab.type('Same password again', PASSWORD);
    await tab.click('button', 'Create wallet');

    await heading('Write down these 12 words');
    await tab.click('button', 'Show the 12 words');
    words = await tab.evaluate<string[]>(
      `[...document.querySelectorAll('ol li')].map((item) => item.lastChild.textContent)`,
    );
    expect(words).toHaveLength(12);
    secrets.set('the recovery phrase', words.slice(0, 3).join(' '));

    await tab.click('link', 'I wrote them down');
    await heading('Check your copy');
    const labels = await tab.evaluate<string[]>(
      `[...document.querySelectorAll('label')].map((label) => label.textContent)`,
    );
    for (const label of labels) await tab.type(label, words[Number(label.slice(5)) - 1] ?? '');
    await tab.click('button', 'Check');
    await heading('Home');
    expect(await tab.text()).not.toContain('isn’t written down');
  });

  test('opens in the popup, stays open without the service worker, and locks everywhere', async () => {
    await browser.stopServiceWorker();
    const popup = await browser.open('popup.html', POPUP);
    await popup.see('heading', 'Home');
    await popup.click('button', 'Lock');
    await popup.see('heading', 'Unlock Kiwi');
    await heading('Unlock Kiwi');
    // People open the popup and start to type.
    expect(await popup.evaluate('document.activeElement.name')).toBe('password');

    await popup.type('Password', 'not the password');
    await popup.press('Enter', 13);
    await waitFor('the error', async () =>
      (await popup.text()).includes('Wrong password.') ? true : undefined,
    );
    await popup.type('Password', PASSWORD);
    await popup.press('Enter', 13);
    await popup.see('heading', 'Home');
    await heading('Home');
    expect(popup.complaints).toEqual([]);
    await popup.close();
  });

  test('locks itself when the time is up, even while the service worker is stopped', async () => {
    const session = await tab.evaluate<{ session: { sessionKey: string } }>(
      `chrome.storage.session.get('session')`,
    );
    secrets.set('the key to the vault', session.session.sessionKey);
    // Moves the end of the session to one second from now, instead of waiting for minutes.
    await tab.evaluate(`(async () => {
      const { session } = await chrome.storage.session.get('session');
      const lockAt = Date.now() + 1000;
      await chrome.storage.session.set({ session: { ...session, lockAt } });
      await chrome.alarms.create('auto-lock', { when: lockAt });
    })()`);
    await browser.stopServiceWorker();
    await heading('Unlock Kiwi');
    expect(await tab.evaluate(`chrome.storage.session.get(null)`)).toEqual({});
  });
});

test('the locked screens are accessible', async () => {
  await expectAccessible(browser, tab, ['/forgot', '/']);
});

describe('an imported wallet', () => {
  test('replaces one that was erased on purpose', async () => {
    await tab.click('link', 'I forgot my password');
    await tab.type('Type “erase” to confirm', 'erase');
    await tab.click('button', 'Erase this wallet');
    await heading('A wallet only you can open');
    expect(Object.keys(await tab.evaluate(`chrome.storage.local.get(null)`))).toEqual([
      'changedAt',
    ]);
  });

  test('finds the accounts of other wallets and of Kiwi 3.0', async () => {
    secrets.set('the imported phrase', PHRASE.split(' ').slice(-3).join(' '));
    await tab.click('link', 'I already have one');
    await tab.go('/import/phrase');
    await tab.type('Recovery phrase', PHRASE);
    await tab.evaluate(`document.querySelector('[role=checkbox]').click()`);
    await typeVisibly(tab, 'New password', PASSWORD);
    await tab.type('Same password again', PASSWORD);
    await tab.click('button', 'Import wallet');
    await heading('Find your Kiwi 3.0 account');

    const [, second] = foundry.kiwi3;
    await waitFor('the list', async () =>
      (await tab.text()).includes(second?.address.slice(0, 8) ?? '?') ? true : undefined,
    );
    await tab.evaluate(`document.querySelectorAll('[role=checkbox]')[1].click()`);
    await tab.click('button', 'Add to my wallet');
    await heading('Home');
    const { answer } = await tab.evaluate<{ answer: { accounts: { address: string }[] } }>(
      `chrome.runtime.sendMessage({ name: 'getState', fields: {} })`,
    );
    expect(answer.accounts.map(({ address }) => address)).toEqual([FIRST, second?.address]);
  });

  test('gives an account a name', async () => {
    await tab.go('/accounts/1');
    await heading('Account 1');
    await tab.type('Name', ACCOUNT_NAME);
    await tab.click('button', 'Save name');
    await heading(ACCOUNT_NAME);
  });

  test('is accessible on every screen', async () => {
    await expectAccessible(browser, tab, [
      '/backup',
      '/send',
      '/receive',
      '/tokens',
      '/activity',
      '/accounts',
      '/accounts/add',
      '/accounts/add/key',
      '/accounts/add/kiwi3',
      '/accounts/2',
      '/accounts/2/key',
      '/networks',
      '/networks/add',
      '/networks/2',
      '/networks/2/server',
      '/settings',
      '/settings/password',
      '/settings/phrase',
      '/settings/backup',
      '/settings/erase',
      '/',
    ]);
  });

  test('says when a network cannot be reached', async () => {
    await tab.see('link', 'Network: Ethereum, not connected');
    expect(await tab.text()).toContain('can’t reach Ethereum right now');
  });

  test('connects to a network on a server of the user’s choice', async () => {
    await tab.go('/networks/add');
    await tab.type('Server address', `${server.url}${SERVER_KEY}`);
    await tab.click('button', 'Continue');
    await heading('Name this network');
    expect(await tab.text()).toContain('is on chain ID 31337');
    await tab.type('Name', 'Test chain');
    await tab.type('Currency', 'TEST');
    await tab.click('button', 'Add network');
    await tab.see('link', 'Network: Test chain, connected');

    await tab.go('/networks/8');
    await waitFor('the fee', async () =>
      (await tab.text()).includes('About 0.000021 TEST now') ? true : undefined,
    );
    expect(await tab.text()).toContain('Works, latest block 1,000');
    expect(await tab.text()).not.toContain(SERVER_KEY);
  });

  test('refuses a server that is suddenly on another network', async () => {
    server.answers.set('eth_chainId', '0x1');
    await tab.go('/networks');
    await tab.click('link', 'About Test chain');
    await waitFor('the warning', async () =>
      (await tab.text()).includes('Is on chain ID 1, so Kiwi won’t use it') ? true : undefined,
    );
    server.answers.set('eth_chainId', '0x7a69');
  });

  test('asks no server anything while it is locked, and its pages never can', async () => {
    await tab.go('/');
    await tab.see('link', 'Network: Test chain, connected');
    await tab.click('button', 'Lock');
    await heading('Unlock Kiwi');
    server.requests.length = 0;
    const page = await browser.open('popup.html', POPUP);
    await page.see('heading', 'Unlock Kiwi');
    const reached = await page.evaluate(
      `fetch('${server.url}').then(() => 'reached it', () => 'refused')`,
    );
    expect(reached).toBe('refused');
    await page.close();
    expect(server.requests).toEqual([]);
    await tab.type('Password', PASSWORD);
    await tab.click('button', 'Unlock');
    await tab.see('link', 'Network: Test chain, connected');
    expect(server.requests).not.toEqual([]);
  });

  test('takes a private key, and shows it again only for the password', async () => {
    secrets.set('the private key', foundry.privateKey.slice(2));
    await tab.go('/accounts/add/key');
    await typeVisibly(tab, 'Private key', foundry.privateKey);
    await tab.click('button', 'Import account');
    await heading('Home');

    await tab.go('/accounts/3/key');
    await heading('Private key of Imported account 1');
    await tab.type('Password', PASSWORD);
    await tab.click('button', 'Show the key');
    await tab.see('button', 'Copy key');
    const shown = await tab.evaluate<string>(
      `(() => { getSelection().selectAllChildren(document.querySelector('p.font-mono')); return getSelection().toString(); })()`,
    );
    expect(shown).toBe(foundry.privateKey);
  });

  describe('on a real node', () => {
    const says = (text: string) =>
      waitFor(`"${text}"`, async () => ((await tab.text()).includes(text) ? true : undefined));
    const received = async () =>
      BigInt(await node.rpc<string>('eth_getBalance', RECIPIENT, 'latest'));
    const prepare = async (amount: string) => {
      await tab.go('/');
      await tab.go('/send');
      await tab.type('To', RECIPIENT);
      await tab.type('Amount', amount);
      await tab.click('button', 'Continue');
      await heading('Check this before you send');
    };

    test('shows real balances', async () => {
      await tab.go('/networks/add');
      await tab.type('Server address', node.url);
      await tab.click('button', 'Continue');
      await tab.type('Name', 'Real node');
      await tab.type('Currency', 'REAL');
      await tab.click('button', 'Add network');
      await tab.see('link', 'Network: Real node, connected');
      // The account of a private key was imported last. The first one owns something here.
      await tab.go('/accounts');
      await tab.evaluate(`document.querySelector('ul[aria-label=Accounts] button').click()`);
      await says('10,000');
    });

    test('sends, even if the service worker stops before the user approves', async () => {
      await prepare('1.5');
      expect(await tab.text()).toContain('1.5 REAL');
      expect(await tab.text()).toContain('Nobody has used this address on Real node yet');
      await browser.stopServiceWorker();
      await tab.click('button', 'Send now');
      await says('Confirmed');
      await heading('Sent 1.5 REAL');
      expect(await received()).toBe(15n * 10n ** 17n);
    });

    test('makes a waiting transfer faster, and only one of the two happens', async () => {
      await node.rpc('evm_setAutomine', false);
      await prepare('2');
      await tab.click('button', 'Send now');
      await heading('Sending 2 REAL');
      await tab.click('button', 'Make it faster');
      await heading('Send it again, faster');
      await tab.click('button', 'Send with the higher fee');
      await heading('Sending 2 REAL');
      await node.mine();
      await heading('Sent 2 REAL');
      expect(await received()).toBe(35n * 10n ** 17n);
    });

    test('cancels a waiting transfer', async () => {
      await prepare('4');
      await tab.click('button', 'Send now');
      await heading('Sending 4 REAL');
      await tab.click('button', 'Cancel it');
      await heading('Cancel this');
      await tab.click('button', 'Cancel it now');
      await heading('Cancellation');
      await node.mine();
      await says('Confirmed');
      expect(await received()).toBe(35n * 10n ** 17n);
      await node.rpc('evm_setAutomine', true);
    });

    test('adds a token by its address, and sends it', async () => {
      const hash = await node.rpc<string>('eth_sendTransaction', {
        from: FIRST,
        data: tokens.Good,
      });
      const receipt = await waitFor('the token', async () => {
        const found = await node.rpc<{ contractAddress: string } | null>(
          'eth_getTransactionReceipt',
          hash,
        );
        return found ?? undefined;
      });
      await tab.go('/tokens');
      await tab.evaluate(`document.querySelector('input[type=search]').focus()`);
      await tab.send('Input.insertText', { text: receipt.contractAddress });
      await tab.click('button', 'Look up this token');
      await tab.click('button', 'Add GOOD');
      await tab.go('/');
      await says('1,000,000');

      await tab.go('/send');
      await says('GOOD, you have');
      await tab.evaluate(`(() => {
        const select = document.querySelector('select');
        select.value = select.options[1].value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await tab.type('To', RECIPIENT);
      await tab.type('Amount', '12.5');
      await tab.click('button', 'Continue');
      await heading('Check this before you send');
      expect(await tab.text()).toContain('Kiwi does not know this token');
      await tab.click('button', 'Send now');
      await heading('Sent 12.5 GOOD');
      const data = `0x70a08231${RECIPIENT.slice(2).padStart(64, '0')}`;
      const owned = await node.rpc<string>(
        'eth_call',
        { to: receipt.contractAddress, data },
        'latest',
      );
      expect(BigInt(owned)).toBe(12_500_000n);
    });

    test('adds an NFT by hand, and sends it', async () => {
      const deployed = async (hash: string) => {
        await node.mine();
        const receipt = await node.rpc<{ contractAddress: string }>(
          'eth_getTransactionReceipt',
          hash,
        );
        return receipt.contractAddress;
      };
      const abi = parseAbi(['function make(uint256)', 'function ownerOf(uint256)']);
      const cards = await deployed(
        await node.rpc('eth_sendTransaction', { from: FIRST, data: tokens.Cards }),
      );
      const data = encodeFunctionData({ abi, functionName: 'make', args: [42n] });
      await node.rpc('eth_sendTransaction', { from: FIRST, to: cards, data });
      await node.mine();
      secrets.set('the address of a collection', cards);
      secrets.set('the name of an NFT', NFT);

      await expectAccessible(browser, tab, ['/nfts', '/nfts/add']);
      await tab.type('Collection', cards);
      await tab.click('button', 'Look it up');
      await says('Kiwi Cards');
      await expectNoProblems(tab, 'a collection that was found');
      await tab.click('button', 'Add it to the gallery');
      await heading('NFTs on Real node');
      await tab.click('link', `${NFT} Unverified`);
      await heading(NFT);
      await says('Real node confirms that this is yours.');
      await says('Kiwi has no safe copy of the picture.');
      await expectNoProblems(tab, 'an NFT');

      await tab.click('link', 'Send');
      await tab.type('To', RECIPIENT);
      await tab.click('button', 'Continue');
      await heading('Check this before you send');
      await expectNoProblems(tab, 'an NFT to be sent');
      await tab.click('button', 'Send now');
      await heading(`Sent ${NFT}`);
      const question = encodeFunctionData({ abi, functionName: 'ownerOf', args: [42n] });
      const owner = await node.rpc<string>('eth_call', { to: cards, data: question }, 'latest');
      expect(owner).toContain(RECIPIENT.slice(2));
      await tab.go('/nfts');
      await says('Nothing in your gallery yet.');
    });

    test('sends once or not at all, whenever the browser stops the service worker', async () => {
      let expected = await received();
      for (const delay of [10, 40, 60, 80, 150]) {
        await prepare('0.1');
        await tab.click('button', 'Send now');
        await new Promise((resolve) => setTimeout(resolve, delay));
        await browser.stopServiceWorker();
        const outcome = await waitFor('an outcome', async () =>
          /Sent 0\.1 REAL|out of date/.exec(await tab.text())?.at(0),
        );
        if (outcome !== 'out of date') expected += 10n ** 17n;
        expect(await received()).toBe(expected);
      }
    });

    test('is accessible on the screens about a transfer', async () => {
      await expectAccessible(browser, tab, ['/activity', '/activity/1', '/']);
    });
  });

  test('gets a new password, and the old one stops working', async () => {
    await tab.go('/settings/password');
    await tab.type('Current password', PASSWORD);
    await typeVisibly(tab, 'New password', NEW_PASSWORD);
    await tab.type('Same password again', NEW_PASSWORD);
    await tab.click('button', 'Change password');
    await heading('Settings');
    await tab.click('button', 'Lock');
    await heading('Unlock Kiwi');
    await tab.type('Password', PASSWORD);
    await tab.click('button', 'Unlock');
    await waitFor('the error', async () =>
      (await tab.text()).includes('Wrong password.') ? true : undefined,
    );
    await tab.type('Password', NEW_PASSWORD);
    await tab.click('button', 'Unlock');
    await heading('Settings');
  });

  test('comes back from its backup file', async () => {
    await tab.go('/settings/backup');
    await tab.click('button', 'Save the file');
    const file = await waitFor('the download', () => {
      const name = readdirSync(browser.folder).find((entry) =>
        /^kiwi-backup-.*\.json$/.test(entry),
      );
      return Promise.resolve(name && join(browser.folder, name));
    });

    await tab.go('/settings/erase');
    await tab.type('Type “erase” to confirm', 'erase');
    await tab.click('button', 'Erase this wallet');
    await heading('A wallet only you can open');

    await tab.go('/import/backup');
    await heading('Open a backup file');
    await tab.chooseFile('input[type=file]', file);
    await tab.type('Password of this backup', NEW_PASSWORD);
    await tab.click('button', 'Open backup');
    await heading('Home');
    await tab.see('link', 'Network: Real node, connected');
    await tab.go('/accounts');
    await heading('Accounts');
    expect(await tab.text()).toContain('Imported account 1');
  });
});

test('neither the pages nor the content security policy had anything to complain about', () => {
  expect(tab.complaints).toEqual([]);
});

test('nothing secret or private was ever written to disk, not even when Chrome closes in the middle', async () => {
  // An erased wallet has to be gone from Chrome's files too, although it was encrypted.
  const salt = await tab.evaluate<string>(
    `chrome.storage.local.get('vault').then(({ vault }) => /"salt":"([0-9a-f]+)"/.exec(vault)[1])`,
  );
  // Chrome locks most of its other files while it runs.
  expect(filesWith(salt, /^\d+\.log$/)).not.toEqual([]);
  secrets.set('the erased vault', salt);
  await tab.go('/settings/erase');
  await tab.type('Type “erase” to confirm', 'erase');
  await tab.click('button', 'Erase this wallet');
  await heading('A wallet only you can open');

  // Chrome saves the text of open pages, to restore them. A visible password once ended up on disk this way.
  await tab.go('/import/phrase');
  await tab.type('Recovery phrase', PHRASE);
  await typeVisibly(tab, 'New password', PASSWORD);
  await tab.type('Same password again', NEW_PASSWORD);
  const other = await browser.open('wallet.html#/import/key');
  await other.see('heading', 'Paste your private key');
  await typeVisibly(other, 'Private key', foundry.privateKey);
  await browser.close();

  // This has to be there. Otherwise the search would be looking in the wrong place.
  expect(filesWith('changedAt')).not.toEqual([]);
  expect(secrets.size).toBe(13);
  for (const [name, secret] of secrets) expect(filesWith(secret), name).toEqual([]);
});
