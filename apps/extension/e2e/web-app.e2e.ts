// Kiwi's own website in real Chrome, with the headers of the real server. For the extension, it is a website like any
// other. `pnpm test:e2e` builds both first.

import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type Hex, toHex } from 'viem';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { type Anvil, startAnvil } from '../../../packages/blockchain-sdk/test/anvil.ts';
import { listen } from '../../../packages/blockchain-sdk/test/ports.ts';
import foundry from '../../../packages/wallet-core/test/vectors/foundry.json' with { type: 'json' };
import { expectNoProblems } from './accessibility.ts';
import { Browser, type Page, waitFor } from './browser.ts';

const pathOf = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const WEB = pathOf('../../web/dist');
const HEADERS = [
  ...readFileSync(pathOf('../../../infrastructure/nginx/web.conf'), 'utf8').matchAll(
    /add_header (\S+) "([^"]+)" always;/g,
  ),
].map(([, name = '', value = '']) => [name, value] as const);
const TYPES: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
/** The files of the web app, by the path that the browser asks for. Nothing else gets out. */
const FILES = new Map(
  readdirSync(WEB, { recursive: true, encoding: 'utf8' })
    .filter((name) => extname(name) in TYPES)
    .map((name) => [`/${name.replaceAll('\\', '/')}`, join(WEB, name)]),
);
const OFFLINE = '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost';
const SEPOLIA = 11155111;
const PHRASE = foundry.accounts[0]?.phrase ?? '';
const RECIPIENT = '0x7777777777777777777777777777777777001234';

const server = createServer(({ url = '/' }, response) => {
  for (const [name, value] of HEADERS) response.setHeader(name, value);
  const file = FILES.get(url === '/' ? '/index.html' : url);
  if (file === undefined) {
    response.writeHead(404).end();
    return;
  }
  response.setHeader('content-type', TYPES[extname(file)] ?? '');
  response.end(readFileSync(file));
});

let browser: Browser;
let wallet: Page;
let site: Page;
let node: Anvil;

const says = (page: Page, text: string | RegExp) =>
  waitFor(String(text), async () => (new RegExp(text).test(await page.text()) ? true : undefined));
async function tell(name: string, fields: object = {}): Promise<void> {
  const message = JSON.stringify({ name, fields });
  const reply = await wallet.evaluate(`chrome.runtime.sendMessage(${message})`);
  expect(reply, name).toMatchObject({ ok: true });
}
async function accept(title: string, action: string): Promise<void> {
  const window = await browser.window('request.html');
  await window.see('heading', title);
  await waitFor(`"${action}" to work`, () =>
    window.evaluate<true | undefined>(
      `document.querySelector('[type=submit]:not([aria-disabled])') ? true : undefined`,
    ),
  );
  await window.click('button', action);
  await waitFor('the window to close', async () =>
    (await browser.count('request.html')) === 0 ? true : undefined,
  );
}

beforeAll(async () => {
  // A test network that this site knows, on this computer.
  node = await startAnvil('--chain-id', String(SEPOLIA));
  browser = await Browser.launch(pathOf('../dist'), [OFFLINE]);
  wallet = await browser.open('wallet.html');
  await wallet.see('link', 'Create a wallet');
  await tell('importPhrase', { phrase: PHRASE, password: 'plum engine velvet 42' });
  await tell('setServer', { chainId: SEPOLIA, server: node.url });
  site = await browser.visit(`http://localhost:${String(await listen(server))}/`);
});
afterAll(async () => {
  node.stop();
  server.close();
  await browser.close();
  browser.removeFolder();
});

test('finds the extension, and connects only when the user agrees in its window', async () => {
  expect(HEADERS.map(([name]) => name)).toContain('Content-Security-Policy');
  await site.see('heading', 'Connect Kiwi');
  await expectNoProblems(site);
  await site.click('button', 'Connect');
  await accept('Connect this website?', 'Connect');
  await site.see('heading', 'Your account');
});

test('shows the network and the balance that the extension gives it', async () => {
  await site.evaluate(`{
    const select = document.querySelector('select');
    const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    set.call(select, '${String(SEPOLIA)}');
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }`);
  await accept('Use Sepolia on this website?', 'Switch');
  await site.see('heading', 'On Sepolia');
  await says(site, /10,000/);
  await expectNoProblems(site);
});

test('sends through the window of the extension, and sees the result', async () => {
  await site.type('To', RECIPIENT);
  await site.type('Amount', '1.25');
  await site.click('button', 'Continue in Kiwi');
  await accept('Send this?', 'Approve');
  await says(site, /1\.25 SepoliaETH to 0x777777…001234\s+Confirmed/);
  const balance = await node.rpc<Hex>('eth_getBalance', RECIPIENT, 'latest');
  expect(balance).toBe(toHex(1_250_000_000_000_000_000n));
  await says(site, /9,998\.7/);
});

test('ends the connection from its own side', async () => {
  await site.click('button', 'Disconnect');
  await site.see('heading', 'Connect Kiwi');
  // Nothing was blocked by its own policy, and nothing went wrong.
  expect(site.complaints).toEqual([]);
});
