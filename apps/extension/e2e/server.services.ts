// The wallet with the optional server, and nothing pretends: the built extension in real Chrome, the API and the
// indexer in Rust, PostgreSQL, Redis, and a blockchain on this computer. Run it with `pnpm test:services`.

import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  type Hex,
  keccak256,
  toHex,
} from 'viem';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Anvil, startAnvil } from '../../../packages/blockchain-sdk/test/anvil.ts';
import tokens from '../../../packages/blockchain-sdk/test/contracts/test-tokens.json' with { type: 'json' };
import foundry from '../../../packages/wallet-core/test/vectors/foundry.json' with { type: 'json' };
import { expectAccessible } from './accessibility.ts';
import { startBackend } from './backend.ts';
import { Browser, type Page, waitFor } from './browser.ts';

const BUILT = fileURLToPath(new URL('../dist', import.meta.url));
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').trim();

const PASSWORD = 'plum engine velvet 42';
const PHRASE = foundry.accounts[0]?.phrase ?? '';
const ME = foundry.accounts[0]?.address ?? '';
const FRIEND = foundry.accounts[1]?.address ?? '';
/** An app that may spend a token. */
const SPENDER = '0x7777777777777777777777777777777777001234';
const NAME = 'Zebra holiday fund';

const MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const PRICES = {
  // ETH in US dollars, and USDC in US dollars. The API reads both from Chainlink.
  '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419': 3000.5,
  '0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6': 1,
};
const ETHER = 10n ** 18n;

/** Only this computer exists. */
const OFFLINE = ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'];

/** The built extension, as if the user had already allowed messages. No program can click on that question of Chrome. */
const extension = mkdtempSync(join(tmpdir(), 'kiwi-extension-'));

let node: Anvil;
let backend: Awaited<ReturnType<typeof startBackend>>;
let browser: Browser;
let tab: Page;

/** Answers every question like a price feed that was updated just now. */
function feed(price: number): Hex {
  const answer = BigInt(Math.round(price * 1e8))
    .toString(16)
    .padStart(16, '0');
  // Round 1, the price, the time twice, and round 1 again.
  return `0x600160005267${answer}60205242604052426060526001608052 60a06000f3`.replace(
    ' ',
    '',
  ) as Hex;
}

const pay = (value: bigint) =>
  node.rpc('eth_sendTransaction', { from: FRIEND, to: ME, value: toHex(value) });
/** The indexer looks a few blocks into the past, because the newest ones can still change. */
const mine = () => node.rpc('anvil_mine', toHex(4));
const call = (from: string, functionName: 'transfer' | 'approve', to: string, amount: bigint) =>
  node.rpc('eth_sendTransaction', {
    from,
    to: USDC,
    data: encodeFunctionData({ abi: erc20Abi, functionName, args: [to as Hex, amount] }),
  });

const says = (page: Page, text: string | RegExp) =>
  waitFor(String(text), async () => {
    const shown = await page.text();
    return (typeof text === 'string' ? shown.includes(text) : text.test(shown)) || undefined;
  }).catch(async (error: unknown) => {
    throw new Error(`${String(error)}. The page says: ${await page.text()}`, { cause: error });
  });

/** Asks the service worker from inside a page, for steps that the other test already does by hand. */
async function ask(page: Page, name: string, fields: object = {}) {
  const message = JSON.stringify({ name, fields });
  const reply = await page.evaluate<{ ok: boolean }>(`chrome.runtime.sendMessage(${message})`);
  expect(reply, name).toMatchObject({ ok: true });
}

async function openWallet(page: Page, server: string) {
  await page.see('link', 'Create a wallet');
  await ask(page, 'importPhrase', { phrase: PHRASE, password: PASSWORD });
  await ask(page, 'setServer', { chainId: 1, server });
  await page.see('heading', 'Home');
  await says(page, /\d,\d{3}\.\d+ ETH/);
}

async function connect(page: Page) {
  await page.go('/services');
  await page.type('Server address', backend.url);
  await page.click('button', 'Connect Account 1');
  await says(page, `Kiwi asks ${backend.host}`);
}

beforeAll(async () => {
  node = await startAnvil('--chain-id', '1');
  const multicall = read('../../../backend/blockchain-indexer/tests/multicall3.txt');
  await node.rpc('anvil_setCode', MULTICALL, multicall);
  for (const [address, price] of Object.entries(PRICES)) {
    await node.rpc('anvil_setCode', address, feed(price));
  }
  // A token of the tests at the address of the real one.
  const hash = await node.rpc<Hex>('eth_sendTransaction', { from: ME, data: tokens.Shared });
  await node.mine();
  const receipt = await node.rpc<{ contractAddress: Hex }>('eth_getTransactionReceipt', hash);
  const code = await node.rpc<Hex>('eth_getCode', receipt.contractAddress, 'latest');
  await node.rpc('anvil_setCode', USDC, code);
  for (const owner of [ME, FRIEND]) {
    const types = [{ type: 'address' }, { type: 'uint256' }] as const;
    const slot = keccak256(encodeAbiParameters(types, [owner as Hex, 4n]));
    await node.rpc('anvil_setStorageAt', USDC, slot, toHex(1_000_000_000n, { size: 32 }));
  }

  cpSync(BUILT, extension, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(BUILT, 'manifest.json'), 'utf8')) as {
    permissions: string[];
    optional_permissions?: string[];
  };
  manifest.permissions.push(...(manifest.optional_permissions ?? []));
  delete manifest.optional_permissions;
  writeFileSync(join(extension, 'manifest.json'), JSON.stringify(manifest));

  backend = await startBackend(1, node.url);
  browser = await Browser.launch(extension, OFFLINE);
  tab = await browser.open('wallet.html');
});
afterAll(async () => {
  await browser.close();
  browser.removeFolder();
  await backend.stop();
  node.stop();
  rmSync(extension, { recursive: true, force: true });
});

test('the wallet works before there is a server', async () => {
  await openWallet(tab, node.url);
  expect(await tab.text()).not.toMatch(/\$|unavailable/);
});

test('an account connects, and things have a value', async () => {
  await connect(tab);
  await says(tab, 'This account is connected.');
  await tab.go('/');
  await says(tab, /\$30,00\d,\d{3}\.\d\d on Ethereum/);
  await says(tab, '$1,000.00');
  await tab.click('link', 'All networks');
  await says(tab, 'Everything on all networks');
  await says(tab, 'USDC Ethereum');
});

test('a payment shows up by itself, while the page is open', async () => {
  await tab.go('/receive');
  await says(tab, 'Nothing yet. This page notices when something does.');
  await pay((3n * ETHER) / 2n);
  await call(FRIEND, 'transfer', ME, 25_000_000n);
  await mine();
  await says(tab, '+1.5 ETH');
  await says(tab, '+25 USDC');
  await tab.go('/activity');
  await says(tab, 'Everything on Ethereum since');
});

test('the browser says so, if the user has allowed that', async () => {
  await tab.go('/services');
  await tab.see('checkbox', 'A payment arrives');
  await tab.evaluate(
    'chrome.notifications.getAll().then((all) => Promise.all(Object.keys(all).map((id) => chrome.notifications.clear(id))))',
  );
  await pay(ETHER);
  await mine();
  const shown = await waitFor('a message', async () => {
    const all = await tab.evaluate<Record<string, boolean>>('chrome.notifications.getAll()');
    return Object.keys(all).length > 0 ? Object.keys(all) : undefined;
  });
  expect(shown).toEqual(['transfers']);
});

test('a permission is noticed, and taken back', async () => {
  await call(ME, 'approve', SPENDER, 2n ** 256n - 1n);
  await mine();
  await tab.go('/permissions');
  await says(tab, 'All of it, now and later');
  // Now every new screen has something to show.
  const paths = ['/', '/portfolio', '/activity', '/receive', '/services', '/permissions'];
  await expectAccessible(browser, tab, paths);
  await tab.click('button', 'Take it back');
  await tab.see('heading', 'Take back this permission');
  await tab.click('button', 'Take it back');
  await tab.see('heading', 'Permission for USDC');
  await says(tab, 'Confirmed');
  await tab.go('/permissions');
  await says(tab, 'Nobody, as far as the server knows.');
});

describe('a second device', () => {
  let other: Browser;
  let page: Page;
  beforeAll(async () => {
    other = await Browser.launch(extension, OFFLINE);
    page = await other.open('wallet.html');
  });
  afterAll(async () => {
    await other.close();
    other.removeFolder();
  });

  test('gets the names from the first one', async () => {
    await ask(tab, 'addAccount');
    await ask(tab, 'renameAccount', { address: FRIEND, name: NAME });
    await ask(tab, 'selectAccount', { address: ME });
    await tab.go('/services');
    await tab.click('button', 'Turn it on');
    await says(tab, 'Last checked on');

    // This one reaches the blockchain through the API, which its operator has allowed.
    await openWallet(page, `${backend.url}api/v1/rpc/1`);
    await connect(page);
    await page.click('button', 'Turn it on');
    await says(page, 'Last checked on');
    await page.go('/accounts');
    await says(page, NAME);
    expect(page.complaints).toEqual([]);
  });
});

test('without the server, only what comes from there is missing', async () => {
  await backend.stop();
  await tab.go('/send');
  await tab.type('To', FRIEND);
  await tab.type('Amount', '2');
  await tab.click('button', 'Continue');
  await tab.see('heading', 'Check this before you send');
  await tab.click('button', 'Send now');
  await says(tab, 'Confirmed');
  await tab.go('/activity');
  await says(tab, 'Payments that arrived may be missing here.');
  await tab.go('/');
  await says(tab, 'Price unavailable');

  await tab.go('/services');
  await tab.click('button', 'Disconnect and delete my data');
  await tab.click(
    'checkbox',
    'The server is gone. Forget it anyway. What it has stored may still be there.',
  );
  await tab.click('button', 'Disconnect and delete my data');
  await tab.see('textbox', 'Server address');
  expect(tab.complaints.filter((text) => !text.includes('ERR_CONNECTION_REFUSED'))).toEqual([]);
});

test('neither the log of the server nor the disk says who the user is', async () => {
  const log = backend.log().toLowerCase();
  expect(log).toContain('/api/v1/account/transfers');
  expect(log).not.toMatch(/kiwi_[0-9a-f]{8}/);
  for (const address of [ME, FRIEND, SPENDER]) {
    expect(log).not.toContain(address.toLowerCase().slice(2));
  }

  // Chrome holds on to its files while it runs.
  await browser.close();
  const profile = readdirSync(join(browser.folder, 'profile'), {
    recursive: true,
    withFileTypes: true,
  });
  const leaks = profile
    .filter((entry) => entry.isFile())
    .map(({ parentPath, name }) => join(parentPath, name))
    .filter((path) => /kiwi_[0-9a-f]{64}/.test(readFileSync(path).toString('latin1')));
  expect(leaks).toEqual([]);
});
