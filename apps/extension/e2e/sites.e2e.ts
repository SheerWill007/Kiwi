// Websites and Kiwi in real Chrome: the built extension, two websites, and a blockchain on this computer.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  encodeFunctionData,
  erc20Abi,
  type Hex,
  parseAbi,
  recoverMessageAddress,
  toHex,
} from 'viem';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Anvil, startAnvil } from '../../../packages/blockchain-sdk/test/anvil.ts';
import contracts from '../../../packages/blockchain-sdk/test/contracts/test-tokens.json' with { type: 'json' };
import foundry from '../../../packages/wallet-core/test/vectors/foundry.json' with { type: 'json' };
import { expectAccessible, expectNoProblems } from './accessibility.ts';
import { Browser, type Page, waitFor } from './browser.ts';
import { type Result, type SitePage, startSite, visitSite } from './site.ts';

const EXTENSION = fileURLToPath(new URL('../dist', import.meta.url));
const PASSWORD = 'plum engine velvet 42';
const PHRASE = foundry.accounts[0]?.phrase ?? '';
const ME = (foundry.accounts[0]?.address ?? '0x') as Hex;
/** Only this computer exists. */
const OFFLINE = '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost';
/** Too small for the popup, as it is on many laptops. */
const SMALL_SCREEN = '--screen-info={800x600}';
const CHAIN = 4711;
const MOST = 2n ** 256n - 1n;
const APP = parseAbi(['function sell(address token, uint256 amount)']);

let browser: Browser;
let wallet: Page;
let node: Anvil;
let urls: Awaited<ReturnType<typeof startSite>>;
let site: SitePage;
let other: SitePage;

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Asks the service worker something, as Kiwi's own pages do. */
async function tell<T>(name: string, fields: object = {}): Promise<T> {
  const message = JSON.stringify({ name, fields });
  const reply = await wallet.evaluate<{ ok: boolean; answer: T }>(
    `chrome.runtime.sendMessage(${message})`,
  );
  expect(reply, name).toMatchObject({ ok: true });
  return reply.answer;
}

/** The window of Kiwi that shows what a website wants. */
async function request(title: string): Promise<Page> {
  const window = await browser.window('request.html');
  await window.see('heading', title);
  return window;
}
/** The button for yes works a moment after it has appeared, so that nobody clicks it by accident. */
async function accept(window: Page, action: string): Promise<void> {
  await waitFor(`the button "${action}" to work`, () =>
    window.evaluate<true | undefined>(
      `document.querySelector('[type=submit]:not([aria-disabled])') ? true : undefined`,
    ),
  );
  await window.click('button', action);
}
const says = (page: Page, text: string) =>
  waitFor(`"${text}"`, async () => ((await page.text()).includes(text) ? true : undefined));
const noWindow = () =>
  waitFor('the window to close', async () =>
    (await browser.count('request.html')) === 0 ? true : undefined,
  );
/**
 * What a website gets once somebody has decided. Kiwi's window closes only after that, and nobody should take it for the
 * next one.
 */
async function decided(page: SitePage): Promise<Result> {
  const result = await page.result();
  await noWindow();
  return result;
}

beforeAll(async () => {
  node = await startAnvil('--chain-id', String(CHAIN));
  urls = await startSite();
  browser = await Browser.launch(EXTENSION, [OFFLINE, SMALL_SCREEN]);
  wallet = await browser.open('wallet.html');
  await wallet.see('link', 'Create a wallet');
  await tell('importPhrase', { phrase: PHRASE, password: PASSWORD });
  await wallet.see('link', 'Send');
});
afterAll(async () => {
  node.stop();
  urls.close();
  await browser.close();
  browser.removeFolder();
});

describe('a website', () => {
  test('finds Kiwi, and learns nothing else', async () => {
    site = await visitSite(browser, urls.one, false);
    const found = await site.page.evaluate<object[]>(`wallets.map(({ info }) => info)`);
    expect(found).toMatchObject([{ name: 'Kiwi Wallet', rdns: 'app.vercel.kiwiwallet' }]);
    expect(await site.page.evaluate('window.ethereum === wallets[0].provider')).toBe(true);
    expect(await site.ask('eth_accounts')).toEqual({ value: [] });
    expect(await site.ask('eth_chainId')).toEqual({ value: '0x1' });
    expect(await site.ask('eth_getBalance', [ME, 'latest'])).toMatchObject({ code: 4100 });
    expect(await site.ask('eth_sign', [ME, '0x00'])).toMatchObject({ code: 4200 });
  });

  test('cannot listen in on the line between Kiwi’s scripts, nor lend it to a frame', async () => {
    // A script of the page listens to all messages from the very beginning.
    expect(await site.page.evaluate('stolen.length')).toBe(0);
    const inFrame = await site.page.evaluate<string>(`new Promise((resolve) => {
      const frame = document.createElement('iframe');
      frame.src = ${JSON.stringify(urls.other)};
      frame.onload = () => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => resolve('answered');
        window.postMessage('kiwi-wallet:hello', '*', [port2]);
        port1.postMessage({ id: 1, method: 'eth_accounts', params: [] });
        setTimeout(() => resolve('silent'), 500);
      };
      document.body.append(frame);
    })`);
    expect(inFrame).toBe('silent');
  });

  test('could not reach the vault, even with the rights of Kiwi’s own script beside it', async () => {
    const attempt = (code: string) =>
      site.page.evaluateBeside<string>(
        `Promise.resolve().then(() => ${code}).then((found) => 'got ' + JSON.stringify(found), String)`,
      );
    for (const area of ['local', 'session']) {
      expect(await attempt(`chrome.storage.${area}.get()`)).toMatch(
        /not allowed from this context/,
      );
    }
    // Kiwi's own pages may ask these. From a website, nobody even answers.
    for (const name of ['getState', 'getBackupFile', 'getSites']) {
      const ask = `chrome.runtime.sendMessage({ name: '${name}', fields: {} })`;
      expect(await attempt(ask)).not.toMatch(/ok|answer|vault/);
    }
    // Nor does Chrome offer it anything else that could look at tabs or open windows.
    const offered = await site.page.evaluateBeside<string[]>('Object.keys(chrome)');
    expect(offered).toEqual(expect.arrayContaining(['runtime', 'storage']));
    for (const name of ['action', 'alarms', 'tabs', 'windows']) expect(offered).not.toContain(name);
  });

  test('cannot open a window before somebody has used it', async () => {
    await site.start('eth_requestAccounts');
    await pause(500);
    expect(await browser.count('request.html')).toBe(0);
    await wallet.see('button', 'See what it wants');
    await site.page.click('button', 'Use this website');
    await site.start('eth_requestAccounts');
    await expectNoProblems(await request('Connect this website?'));
  });

  test('gets one account once the user says so, and nobody else does', async () => {
    await accept(await request('Connect this website?'), 'Connect');
    expect(await decided(site)).toEqual({ value: [ME] });
    expect(await site.ask('eth_accounts')).toEqual({ value: [ME] });
    expect(await site.events()).toContainEqual(['accountsChanged', [ME]]);
    other = await visitSite(browser, urls.other);
    expect(await other.ask('eth_accounts')).toEqual({ value: [] });
  });

  test('hears no if the user closes the window, or if there is nobody to ask', async () => {
    await other.start('eth_requestAccounts');
    const window = await request('Connect this website?');
    await window.close();
    expect(await decided(other)).toMatchObject({ code: 4001 });
  });

  test('takes its questions with it when it goes away', async () => {
    await other.start('eth_requestAccounts');
    await request('Connect this website?');
    await other.page.evaluate(`void (location.href = '/another-page')`);
    await noWindow();
    expect(await tell('getSiteRequest')).toBeNull();
    await other.page.see('button', 'Use this website');
  });
});

/** An open page of Kiwi would keep waking the service worker. Usually, nobody has one open. */
const withoutWallet = () => {
  const go = (url: string) => wallet.send('Page.navigate', { url });
  beforeAll(() => go('about:blank'));
  afterAll(() => go(`chrome-extension://${browser.extensionId}/wallet.html`));
};

describe('a signature', () => {
  withoutWallet();
  const message = 'Hello Kiwi, from a real browser';

  test('is only made after a yes', async () => {
    await site.start('personal_sign', [toHex(message), ME]);
    const window = await request('Sign this message?');
    expect(await window.text()).toContain(message);
    await expectNoProblems(window);
    await accept(window, 'Sign');
    const { value } = await decided(site);
    expect(await recoverMessageAddress({ message, signature: value as Hex })).toBe(ME);
  });

  test('can wait while Chrome stops Kiwi, and is still there', async () => {
    await site.start('personal_sign', [toHex(message), ME]);
    const window = await request('Sign this message?');
    await browser.stopServiceWorker();
    await accept(window, 'Sign');
    const { value } = await decided(site);
    expect(await recoverMessageAddress({ message, signature: value as Hex })).toBe(ME);
  });

  // A few milliseconds after the question, Kiwi has stored it, but its window is not there yet.
  test.each([0, 3, 6, 9, 12, 20, 40])(
    'is asked for even if Chrome stops Kiwi %d ms after the question',
    async (milliseconds) => {
      await noWindow();
      const text = `${message}, asked ${String(milliseconds)}`;
      await site.start('personal_sign', [toHex(text), ME]);
      await pause(milliseconds);
      await browser.stopServiceWorker();
      await accept(await request('Sign this message?'), 'Sign');
      const { value } = await decided(site);
      expect(await recoverMessageAddress({ message: text, signature: value as Hex })).toBe(ME);
    },
  );

  // Whatever Kiwi was doing at that moment, the website gets exactly one right answer.
  test.each([0, 2, 5, 10, 20, 40, 80])(
    'arrives even if Chrome stops Kiwi %d ms after the yes',
    async (milliseconds) => {
      await noWindow();
      const text = `${message} ${String(milliseconds)}`;
      await site.start('personal_sign', [toHex(text), ME]);
      await accept(await request('Sign this message?'), 'Sign');
      await pause(milliseconds);
      await browser.stopServiceWorker();
      await noWindow();
      const { value } = await site.result();
      expect(await recoverMessageAddress({ message: text, signature: value as Hex })).toBe(ME);
    },
  );
});

describe('a blockchain', () => {
  let token: Hex;
  let app: Hex;
  const deploy = async (data: string) => {
    const hash = await node.rpc('eth_sendTransaction', { from: ME, data });
    const { contractAddress } = await waitFor(
      'the contract',
      async () =>
        (await node.rpc<{ contractAddress: Hex } | null>('eth_getTransactionReceipt', hash)) ??
        undefined,
    );
    return contractAddress;
  };
  beforeAll(async () => {
    token = await deploy(contracts.Shared);
    app = await deploy(contracts.App);
    await node.rpc('anvil_setBalance', app, '0x56bc75e2d63100000');
  });

  test('that Kiwi does not know is added with its real chain ID, for this website only', async () => {
    const network = {
      chainId: toHex(CHAIN),
      chainName: 'Test chain',
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: [node.url],
    };
    await site.start('wallet_addEthereumChain', [network]);
    const window = await request('Add a network?');
    await expectNoProblems(window);
    await accept(window, 'Add and use it');
    expect(await decided(site)).toEqual({ value: null });
    expect(await site.ask('eth_chainId')).toEqual({ value: toHex(CHAIN) });
    expect(await site.events()).toContainEqual(['chainChanged', toHex(CHAIN)]);
    expect(await tell('getState')).toMatchObject({ network: 1 });
    expect(await other.ask('eth_chainId')).toEqual({ value: '0x1' });
    // From now on, it can read there.
    const { value } = await site.ask('eth_getBalance', [app, 'latest']);
    expect(BigInt(value as Hex)).toBe(100n * 10n ** 18n);
  });

  test('gets a permission without a limit only after a second look', async () => {
    const data = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [app, MOST] });
    await site.start('eth_sendTransaction', [{ from: ME, to: token, data }]);
    const window = await request('Let somebody spend a token?');
    await says(window, 'take all your GOOD');
    await expectNoProblems(window);
    await accept(window, 'Approve');
    await says(window, 'If you are sure, tick the box first.');
    await window.click('checkbox', 'I checked this, and I still want it.');
    await window.click('button', 'Approve');
    expect(await decided(site)).toMatchObject({
      value: expect.stringMatching(/^0x[0-9a-f]{64}$/) as unknown,
    });
  });

  const sell = (amount: bigint) => ({
    from: ME,
    to: app,
    data: encodeFunctionData({ abi: APP, functionName: 'sell', args: [token, amount] }),
  });
  const receiptOf = (hash: unknown) =>
    waitFor('the receipt', async () => {
      const { value } = await site.ask('eth_getTransactionReceipt', [hash]);
      return (value as { status: string } | null) ?? undefined;
    });
  const sent = async () => BigInt(await node.rpc<Hex>('eth_getTransactionCount', ME, 'latest'));

  test('gets a trade that does exactly what the window said', async () => {
    await site.start('eth_sendTransaction', [sell(2_000_000n)]);
    const window = await request('Approve this transaction?');
    await window.see('button', 'Approve');
    const text = await window.text();
    expect(text).toMatch(/You give\s+2 GOOD/);
    expect(text).toMatch(/You get\s+About 0\.002 ETH/);
    await accept(window, 'Approve');
    const { value: hash } = await decided(site);
    expect(await receiptOf(hash)).toMatchObject({ status: '0x1' });
  });

  describe('without a page of Kiwi', () => {
    withoutWallet();
    // Around 150 ms, the window closes and the website gets its answer.
    test.each([0, 20, 60, 90, 120, 150, 180, 250])(
      'gets a transaction once, even if Chrome stops Kiwi %d ms after the yes',
      async (milliseconds) => {
        await noWindow();
        const before = await sent();
        await site.start('eth_sendTransaction', [sell(1_000_000n)]);
        const window = await request('Approve this transaction?');
        await accept(window, 'Approve');
        await pause(milliseconds);
        await browser.stopServiceWorker();
        // If nothing had been sent by then, Kiwi does not assume a yes. It looks again and asks again.
        const isOver = () => browser.count('request.html').then((count) => count === 0);
        // It may close while this looks at it.
        const text = () => window.text().catch(() => '');
        await waitFor('an end, or another question', async () =>
          (await isOver()) || (await text()).includes('Kiwi looked again') ? true : undefined,
        );
        if (!(await isOver())) {
          expect(await sent()).toBe(before);
          await accept(window, 'Approve');
        }
        await noWindow();
        const { value: hash } = await site.result();
        expect(await receiptOf(hash)).toMatchObject({ status: '0x1' });
        await pause(200);
        expect(await sent()).toBe(before + 1n);
      },
    );
  });
});

describe('a website that uses viem, as most do', () => {
  /** Starts something in the page, and says later what came out of it. Large numbers come back as text. */
  const start = (code: string) =>
    site.page.evaluate(`void (window.last = (async () => {
      const { createPublicClient, createWalletClient, custom, defineChain } = viem;
      const chain = defineChain({
        id: ${String(CHAIN)},
        name: 'Test chain',
        nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
        rpcUrls: { default: { http: [${JSON.stringify(node.url)}] } },
      });
      const transport = custom(window.ethereum);
      const wallet = createWalletClient({ account: '${ME}', chain, transport });
      const reader = createPublicClient({ chain, transport });
      return JSON.parse(JSON.stringify(await (async () => { ${code} })(), (_, value) =>
        typeof value === 'bigint' ? String(value) : value));
    })().then((value) => ({ value }), (error) => ({ message: error.name, code: error.code })))`);

  test('reads the chain, the account and its permissions', async () => {
    await start(`return [
      await wallet.getChainId(), await wallet.getAddresses(),
      (await wallet.getPermissions())[0].parentCapability, await reader.getBalance({ address: '${ME}' }) > 0n,
    ]`);
    expect(await site.result()).toEqual({ value: [CHAIN, [ME], 'eth_accounts', true] });
  });

  test('sends, and waits for the receipt', async () => {
    await start(`
      const hash = await wallet.sendTransaction({ to: '${ME}', value: viem.parseEther('0.5') });
      const { status, from } = await reader.waitForTransactionReceipt({ hash });
      return [status, from.toLowerCase()];
    `);
    await accept(await request('Send this?'), 'Approve');
    expect(await decided(site)).toEqual({ value: ['success', ME.toLowerCase()] });
  });

  test('signs typed data that viem itself can check', async () => {
    await start(`
      const data = {
        domain: { name: 'Mail', chainId: ${String(CHAIN)} },
        types: { Mail: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }] },
        primaryType: 'Mail',
        message: { to: '${ME}', amount: 2n ** 200n },
      };
      const signature = await wallet.signTypedData(data);
      return reader.verifyTypedData({ ...data, address: '${ME}', signature });
    `);
    const window = await request('Sign this data?');
    expect(await window.text()).toContain((2n ** 200n).toString());
    await accept(window, 'Sign');
    expect(await decided(site)).toEqual({ value: true });
  });

  test('changes the network and back', async () => {
    await start(`await wallet.switchChain({ id: 1 }); return wallet.getChainId();`);
    await accept(await request('Use Ethereum on this website?'), 'Switch');
    expect(await decided(site)).toEqual({ value: 1 });
    await start(`await wallet.switchChain({ id: 31337 });`);
    expect(await site.result()).toMatchObject({ code: 4902 });
    await start(`await wallet.addChain({ chain }); return wallet.getChainId();`);
    await accept(await request('Use Test chain on this website?'), 'Switch');
    expect(await decided(site)).toEqual({ value: CHAIN });
  });

  test('knows what a no means, and why a contract failed', async () => {
    await start(`return wallet.signMessage({ message: 'Hello' });`);
    await (await request('Sign this message?')).click('button', 'Reject');
    expect(await decided(site)).toMatchObject({ message: 'UserRejectedRequestError', code: 4001 });
    await start(`
      const abi = viem.erc20Abi;
      return reader.simulateContract({
        abi, address: '${ME}', functionName: 'transfer', args: ['${ME}', 1n], account: '${ME}',
      });
    `);
    expect(await site.result()).toMatchObject({ message: 'ContractFunctionExecutionError' });
  });
});

describe('the lock', () => {
  test('takes the account away, and unlocking brings it back', async () => {
    const chainId = await site.ask('eth_chainId');
    await tell('lock');
    await waitFor('the lock', async () =>
      JSON.stringify((await site.events()).at(-1)) === '["accountsChanged",[]]' ? true : undefined,
    );
    expect(await site.ask('eth_accounts')).toEqual({ value: [] });
    expect(await site.ask('eth_chainId')).toEqual(chainId);

    await site.start('eth_requestAccounts');
    const window = await request('Unlock Kiwi');
    expect(await window.text()).toContain('is asking for something');
    await expectNoProblems(window);
    await window.type('Password', PASSWORD);
    await window.click('button', 'Unlock');
    // It was connected before, so there is nothing more to decide.
    expect(await decided(site)).toEqual({ value: [ME] });
  });
});

describe('the connection', () => {
  test('is named in the popup over the website, which fits on a small screen', async () => {
    const popup = await wallet.openPopup(site.page);
    await says(popup, urls.one);
    await says(popup, 'Sees Account 1');
    // The popup would like to be 600 pixels high. With less room, Chrome puts a second scrollbar around the page,
    // unless the page takes only what there is.
    await waitFor('the popup to fit', () =>
      popup.evaluate<true | undefined>(`innerHeight < 600 && innerWidth === 360 &&
        document.documentElement.scrollHeight === innerHeight ? true : undefined`),
    );
    await expectNoProblems(popup);
    expect(popup.complaints).toEqual([]);
    await popup.close();
  });

  test('ends when the user says so', async () => {
    await wallet.go('/sites');
    await wallet.see('heading', 'Connected websites');
    await expectAccessible(browser, wallet, ['/sites']);
    await wallet.click('button', `Disconnect ${urls.one}`);
    await waitFor('the end', async () =>
      (await site.events()).some(([, value]) => JSON.stringify(value) === '[]') ? true : undefined,
    );
    expect(await site.ask('eth_accounts')).toEqual({ value: [] });
    expect(await site.ask('personal_sign', ['0x00', ME])).toMatchObject({ code: 4100 });
  });

  test('leaves nothing on the disk that could be read there', async () => {
    for (const { page } of [site, other]) expect(page.complaints).toEqual([]);
    expect(wallet.complaints).toEqual([]);
    await browser.close();
    const folder = join(browser.folder, 'profile/Default/Local Extension Settings');
    const files = readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map(({ parentPath, name }) => readFileSync(join(parentPath, name)).toString('latin1'));
    expect(files.join('')).toContain('vault');
    expect(files.join('')).not.toMatch(/127\.0\.0\.1|localhost|Hello Kiwi/);
  });
});
