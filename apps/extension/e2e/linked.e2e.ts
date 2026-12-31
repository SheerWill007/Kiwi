// Apps outside the browser and Kiwi in real Chrome: the built extension, WalletConnect's servers played by this test, and a
// blockchain on this computer.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type Hex, recoverMessageAddress, toHex } from 'viem';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Anvil, startAnvil } from '../../../packages/blockchain-sdk/test/anvil.ts';
import foundry from '../../../packages/wallet-core/test/vectors/foundry.json' with { type: 'json' };
import {
  type App,
  type AppOptions,
  openApp,
} from '../../../packages/walletconnect/test/fake-app.ts';
import { expectAccessible, expectNoProblems } from './accessibility.ts';
import { Browser, type Page, waitFor } from './browser.ts';
import { decisionsIn, says } from './decisions.ts';
import { buildFor, startWalletConnect } from './walletconnect.ts';

const PASSWORD = 'plum engine velvet 42';
const PHRASE = foundry.accounts[0]?.phrase ?? '';
const ME = (foundry.accounts[0]?.address ?? '0x') as Hex;
const SECOND = (foundry.accounts[1]?.address ?? '0x') as Hex;
/** Only this computer exists. */
const OFFLINE = '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost';
const SEPOLIA = 11155111;

let servers: Awaited<ReturnType<typeof startWalletConnect>>;
let folder: string;
let browser: Browser;
let wallet: Page;
let node: Anvil;
let app: App;
let kiwi: ReturnType<typeof decisionsIn>;

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const chain = `eip155:${String(SEPOLIA)}`;
const open = (options: Partial<AppOptions> = {}) =>
  openApp({
    address: `ws://${servers.host}`,
    WebSocket: globalThis.WebSocket,
    optional: { eip155: { chains: ['eip155:1', chain] } },
    ...options,
  });
const accounts = (one: App) => one.allowed?.namespaces['eip155']?.['accounts'] ?? [];

beforeAll(async () => {
  servers = await startWalletConnect();
  folder = mkdtempSync(join(tmpdir(), 'kiwi-e2e-build-'));
  [node] = await Promise.all([
    startAnvil('--chain-id', String(SEPOLIA)),
    buildFor(servers.host, folder),
  ]);
  browser = await Browser.launch(folder, [OFFLINE]);
  wallet = await browser.open('wallet.html');
  kiwi = decisionsIn(browser, wallet);
  await wallet.see('link', 'Create a wallet');
  await kiwi.tell('importPhrase', { phrase: PHRASE, password: PASSWORD });
  await kiwi.tell('setServer', { chainId: SEPOLIA, server: node.url });
  await wallet.see('link', 'Send');
});
afterAll(async () => {
  node.stop();
  servers.close();
  await browser.close();
  browser.removeFolder();
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('an app outside the browser', () => {
  test('is asked about after the user has pasted its link', async () => {
    expect(servers.relay.visits).toEqual([]);
    app = await open();
    await wallet.go('/sites');
    await wallet.click('link', 'Connect an app');
    await wallet.see('heading', 'Connect an app');
    await expectAccessible(browser, wallet, ['/sites/link']);
    await wallet.type('Link from the app', app.link);
    await wallet.click('button', 'Connect');
    const window = await kiwi.request('Connect this app?');
    await says(window, 'It says that it is swap.example.');
    await expectNoProblems(window);
    expect(app.allowed).toBeUndefined();
    await kiwi.accept(window, 'Connect');
    await kiwi.noWindow();
    expect(await app.connected).toMatchObject({ result: { relay: { protocol: 'irn' } } });
    await waitFor('the first word', () => Promise.resolve(app.allowed && true));
    expect(accounts(app)).toEqual([`eip155:1:${ME}`, `${chain}:${ME}`]);
  });

  test('gets a signature, and its question opens the window by itself', async () => {
    const answer = app.request('personal_sign', [toHex('Hello from a phone'), ME], { chain });
    const window = await kiwi.request('Sign this message?');
    await says(window, 'Hello from a phone');
    await expectNoProblems(window);
    await kiwi.accept(window, 'Sign');
    const { result } = (await answer) as { result: Hex };
    const signed = { message: 'Hello from a phone', signature: result };
    expect(await recoverMessageAddress(signed)).toBe(ME);
    await kiwi.noWindow();
  });

  test('gets a transaction done, on a real blockchain', async () => {
    const call = { from: ME, to: SECOND, value: toHex(10n ** 18n) };
    const answer = app.request('eth_sendTransaction', [call], { chain });
    const window = await kiwi.request('Send this?');
    await says(window, '1 SepoliaETH');
    await kiwi.accept(window, 'Approve');
    const { result: hash } = (await answer) as { result: Hex };
    const receipt = await waitFor(
      'the receipt',
      async () =>
        (await node.rpc<{ status: Hex } | null>('eth_getTransactionReceipt', hash)) ?? undefined,
    );
    expect(receipt.status).toBe('0x1');
    await kiwi.noWindow();
  });

  test('is listed with what it may see, and hears of another account', async () => {
    await kiwi.tell('addAccount');
    await wallet.go('/sites');
    await says(wallet, 'Says it is swap.example. On Ethereum, Sepolia');
    await expectAccessible(browser, wallet, ['/sites']);
    const [{ topic } = { topic: '' }] = await kiwi.tell<{ topic: string }[]>('getLinkedApps');
    await kiwi.tell('setLinkedAppAccount', { topic, address: SECOND });
    await waitFor('the other account', () =>
      Promise.resolve(accounts(app).includes(`${chain}:${SECOND}`) || undefined),
    );
    await kiwi.tell('setLinkedAppAccount', { topic, address: ME });
    await waitFor('the first account', () =>
      Promise.resolve(accounts(app).includes(`${chain}:${ME}`) || undefined),
    );
  });
});

describe('if Chrome stops Kiwi', () => {
  /** An open page of Kiwi would keep waking the service worker. Usually, nobody has one open. */
  const go = (url: string) => wallet.send('Page.navigate', { url });
  beforeAll(() => go('about:blank'));
  afterAll(() => go(`chrome-extension://${browser.extensionId}/wallet.html`));

  // Kiwi has to come back by itself for this. The open window wakes it, and the relay has kept everything else.
  test.each([0, 5, 15, 40, 120])(
    'an app gets one right answer, also %d ms after the yes',
    async (milliseconds) => {
      const text = `Stopped after ${String(milliseconds)}`;
      const answer = app.request('personal_sign', [toHex(text), ME], { chain });
      const window = await kiwi.request('Sign this message?');
      await kiwi.accept(window, 'Sign');
      await pause(milliseconds);
      await browser.stopServiceWorker();
      const { result } = (await answer) as { result: Hex };
      expect(await recoverMessageAddress({ message: text, signature: result })).toBe(ME);
      await kiwi.noWindow();
    },
  );

  test('it comes back by itself, although nobody uses it', async () => {
    await browser.stopServiceWorker();
    const answer = app.request('personal_sign', [toHex('Still here'), ME], { chain });
    // Chrome wakes Kiwi every 30 seconds to look after the connection.
    const window = await kiwi.request('Sign this message?', 45_000);
    // While the question is on the screen, it does not get lost either.
    await browser.stopServiceWorker();
    await pause(300);
    await kiwi.accept(window, 'Sign');
    expect(await answer).toMatchObject({ result: expect.any(String) as unknown });
    await kiwi.noWindow();
  });
});

describe('a connection', () => {
  test('rests while the wallet is locked, and goes on after that', async () => {
    await wallet.see('link', 'Send');
    await kiwi.tell('lock');
    await waitFor('Kiwi to hang up', () =>
      Promise.resolve(servers.relay.present === 1 || undefined),
    );
    const answer = app.request('personal_sign', [toHex('Patience'), ME], { chain });
    await pause(500);
    expect(await browser.count('request.html')).toBe(0);
    await kiwi.tell('unlock', { password: PASSWORD });
    const window = await kiwi.request('Sign this message?');
    await kiwi.accept(window, 'Sign');
    expect(await answer).toMatchObject({ result: expect.any(String) as unknown });
    await kiwi.noWindow();
  });

  test('ends for both sides when the user says so, and then Kiwi calls nobody any more', async () => {
    await wallet.go('/sites');
    await wallet.click('button', 'Disconnect Swap');
    await waitFor('the goodbye', () => Promise.resolve(app.allowed === undefined || undefined));
    await says(wallet, 'Many apps on phones');
    await waitFor('Kiwi to hang up', () =>
      Promise.resolve(servers.relay.present === 1 || undefined),
    );
  });

  test('that others have reported needs a second look', async () => {
    const { relay, hints } = servers;
    relay.attest = ({ message }) => hints.about(message, { isScam: true });
    const other = await open({ name: 'Free money' });
    await kiwi.tell('linkApp', { link: other.link });
    const window = await kiwi.request('Connect this app?');
    await says(window, 'Others have reported this app as a fraud.');
    await expectNoProblems(window);
    await window.close();
    expect(await other.connected).toMatchObject({ error: { code: 5000 } });
  });

  test('leaves no complaint of the browser, and nothing readable in what the relay has seen', () => {
    expect(wallet.complaints).toEqual([]);
    const seen = JSON.stringify([servers.relay.published, servers.relay.visits]).toLowerCase();
    for (const secret of [ME, SECOND, 'swap', 'personal_sign', 'kiwi wallet']) {
      expect(seen.includes(secret.toLowerCase().replace('0x', '')), secret).toBe(false);
    }
  });
});
