import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { toHex } from 'viem';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { AppOptions } from '../../../packages/walletconnect/test/fake-app.ts';
import {
  button,
  field,
  FIRST,
  heading,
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

const SECOND = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const ALICE = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';

let browser: ReturnType<typeof openBrowser>;
const main = () => document.querySelector('main')?.textContent ?? '';

beforeEach(async () => {
  browser = openBrowser({ hasWalletConnect: true });
  await browser.service.importPhrase({ phrase: PHRASE, password: PASSWORD });
  browser.internet.chain(1).give(FIRST, 5n * 10n ** 18n);
});
afterEach(async () => {
  await browser.finish();
  cleanup();
  vi.unstubAllGlobals();
});

const openWindow = () => browser.open('/', 'request');
/** The button for yes works a moment after it has appeared. */
async function press(user: Awaited<ReturnType<typeof openWindow>>['user'], name: string) {
  await waitFor(() => {
    expect(button(name).getAttribute('aria-disabled')).toBeNull();
  });
  await user.click(button(name));
}
/** An app asks to connect, and the user has pasted its link already. */
async function propose(options: Partial<AppOptions> = {}) {
  const app = await browser.walletConnect.app(options);
  const { service, inTurn } = browser;
  await act(async () => (await inTurn(() => service.linkApp({ link: app.link }))).run(inTurn));
  return app;
}
/** Connects an app without looking at the screen for it. */
async function connect(options: Partial<AppOptions> = {}, account = FIRST) {
  const app = await propose(options);
  const { service, inTurn } = browser;
  await act(async () => {
    const request = await (await service.getSiteRequest({})).run(inTurn);
    await (await service.acceptSiteRequest({ id: request?.id ?? '', choice: account })).run(inTurn);
    await app.connected;
  });
  return app;
}
/** Waits until something from an app has arrived. */
const arrives = () =>
  waitFor(() => {
    expect(browser.windows.notes.waiting).toBe(1);
  });
async function expectAccessible() {
  const { violations } = await axe.run(document.body, {
    rules: { 'color-contrast': { enabled: false } },
  });
  expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([]);
}

describe('following a link', () => {
  test('starts in the settings, and leads to the question in the other window', async () => {
    const app = await browser.walletConnect.app();
    const { user } = await browser.open('/settings');
    await user.click(link('Connected websites and apps'));
    await shows('Connected websites and apps');
    await screen.findByText(/^No website\. To connect one/);
    await screen.findByText(/Many apps on phones/);
    await user.click(link('Connect an app'));
    await shows('Connect an app');
    expect(main()).toContain('Whoever sends you one wants to get into your wallet.');
    expect(main()).toContain('they learn your IP address');
    await expectAccessible();

    await user.type(field('Link from the app'), app.link);
    await user.click(button('Connect'));
    await shows('Connected websites and apps');
    expect(browser.windows.notes).toMatchObject({ shown: 1, waiting: 1 });
  });

  test('keeps the browser from remembering the link, because there is a key in it', async () => {
    await browser.open('/sites/link');
    const input = field('Link from the app');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
  });

  test('says next to the field what is wrong with it', async () => {
    const { user } = await browser.open('/sites/link');
    await user.type(field('Link from the app'), 'https://swap.example');
    await user.click(button('Connect'));
    await screen.findByText(/This is not a link from WalletConnect/);
    expect(document.activeElement).toBe(field('Link from the app'));
    expect(field('Link from the app').getAttribute('aria-invalid')).toBe('true');
    await expectAccessible();
  });

  test('says so if nobody can be reached', async () => {
    const app = await browser.walletConnect.app();
    browser.walletConnect.relay.isClosed = true;
    const { user } = await browser.open('/sites/link');
    await user.type(field('Link from the app'), app.link);
    await user.click(button('Connect'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/server does not answer/);
    expect(heading()).toBe('Connect an app');
  });

  test('is not there in a copy of Kiwi without WalletConnect', async () => {
    browser = openBrowser();
    await browser.service.importPhrase({ phrase: PHRASE, password: PASSWORD });
    const { user } = await browser.open('/settings');
    await user.click(link('Connected websites'));
    await shows('Connected websites');
    await screen.findByText(/None\. To connect one/);
    expect(main()).not.toContain('WalletConnect');
    expect(screen.queryByRole('link', { name: 'Connect an app' })).toBeNull();
    expect(browser.requests).not.toContain('getLinkedApps');
  });
});

describe('the question whether to connect an app', () => {
  test('does not claim to know who is asking', async () => {
    await browser.service.addAccount({});
    await browser.service.selectAccount({ address: FIRST });
    const app = await propose({ name: 'Swap', url: 'https://swap.example' });
    const { user } = await openWindow();
    await shows('Connect this app?');
    expect(document.title).toBe('An app is asking | Kiwi Wallet');
    expect(main()).toContain('App, through WalletConnect');
    expect(main()).toContain('It says that it is swap.example.');
    expect(main()).toContain('Kiwi can’t check who this is');
    expect(main()).toContain('Ethereum, Optimism, Base');
    // Nothing from the app is loaded, and nothing can be clicked.
    expect(document.querySelector('main img, main a')).toBeNull();
    await expectAccessible();

    await user.click(screen.getByRole('radio', { name: /Account 2/ }));
    await press(user, 'Connect');
    await waitFor(() => {
      expect(app.allowed?.namespaces['eip155']?.['accounts']?.[0]).toBe(`eip155:1:${SECOND}`);
    });
    await waitFor(() => {
      expect(browser.closed).toHaveBeenCalled();
    });
  });

  test('has no yes if the app needs something that Kiwi does not have', async () => {
    const required = { eip155: { chains: ['eip155:1', 'eip155:43114'] } };
    await propose({ required });
    const { user } = await openWindow();
    await shows('Connect this app?');
    expect(screen.getByRole('alert').textContent).toContain('with the chain ID 43114');
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    await expectAccessible();
    await user.click(button('Reject'));
    await waitFor(() => {
      expect(browser.closed).toHaveBeenCalled();
    });
  });

  test.each<[string, Partial<AppOptions>, RegExp]>([
    [
      'several networks',
      { required: { eip155: { chains: ['eip155:43114', 'eip155:250'] } } },
      /with the chain IDs 43114, 250\. If you trust them, add them/,
    ],
    [
      'another kind of network',
      { optional: { solana: { chains: ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'] } } },
      /Kiwi is only for Ethereum and networks like it/,
    ],
  ])('says what is missing: %s', async (_, options, text) => {
    await propose(options);
    await openWindow();
    expect((await screen.findByRole('alert')).textContent).toMatch(text);
  });

  test('needs a second look if WalletConnect has seen the app somewhere else', async () => {
    const { relay, hints } = browser.walletConnect;
    relay.attest = ({ message }) =>
      hints.about(message, { origin: 'https://evil.example', isScam: true });
    const app = await propose();
    const { user } = await openWindow();
    await shows('Connect this app?');
    expect(main()).toContain('Others have reported this app as a fraud.');
    expect(main()).toContain('WalletConnect has seen this app at evil.example');
    await press(user, 'Connect');
    await screen.findByText('If you are sure, tick the box first.');
    expect(app.allowed).toBeUndefined();
    await user.click(screen.getByRole('checkbox'));
    await press(user, 'Connect');
    await waitFor(() => {
      expect(app.allowed).toBeDefined();
    });
  });

  test('has words for an app without a name', async () => {
    await propose({ name: '', url: '' });
    await openWindow();
    await shows('Connect this app?');
    expect(main()).toContain('No name');
    expect(main()).toContain('It does not name a website.');
  });
});

describe('a question of a connected app', () => {
  test('says that it is from an app, and asks for a second look at a sign-in', async () => {
    const app = await connect();
    const text = `swap.example wants you to sign in with your Ethereum account:\n${FIRST}\n\nURI: https://swap.example`;
    const answer = app.request('personal_sign', [toHex(text), FIRST]);
    await arrives();
    const { user } = await openWindow();
    await shows('Sign this message?');
    expect(main()).toContain('It says that it is swap.example.');
    expect(main()).toContain('Kiwi can’t check that the app belongs to it.');
    await user.click(screen.getByRole('checkbox'));
    await press(user, 'Sign');
    expect(await answer).toMatchObject({ result: expect.any(String) as unknown });
  });

  test('about another network allows that network, and moves nobody', async () => {
    const app = await connect();
    const answer = app.request('wallet_switchEthereumChain', [{ chainId: '0x89' }]);
    await arrives();
    const { user } = await openWindow();
    await shows('Let this app use Polygon, too?');
    expect(main()).toContain('It can then ask you for transactions there as well.');
    await expectAccessible();
    await press(user, 'Allow');
    expect(await answer).toEqual({ result: null });
  });

  test('about a new network says who has chosen it', async () => {
    const app = await connect();
    const network = {
      chainId: '0xa86a',
      chainName: 'Avalanche',
      nativeCurrency: { name: 'AVAX', symbol: 'AVAX', decimals: 18 },
      rpcUrls: ['https://avalanche.example/'],
    };
    void app.request('wallet_addEthereumChain', [network]);
    await arrives();
    await openWindow();
    await shows('Add a network?');
    expect(main()).toContain('The app has chosen all of this');
  });

  test('is mentioned on the start page, and on the lock', async () => {
    const app = await connect({ name: 'Swap', url: 'https://swap.example' });
    void app.request('personal_sign', [toHex('Hi'), FIRST]);
    await arrives();
    const page = await browser.open('/', 'popup');
    await screen.findByText('An app that calls itself swap.example');
    page.unmount();

    await browser.service.lock({});
    await openWindow();
    await shows('Unlock Kiwi');
    // While it is locked, nobody gets to know more than that.
    expect(main()).toContain('An app is asking for something. Unlock Kiwi to see what it is.');
    expect(main()).not.toContain('swap');
  });

  test('leaves a trace in the activity that says who claimed to be asking', async () => {
    const app = await connect();
    const answer = app.request('eth_sendTransaction', [{ from: FIRST, to: ALICE, value: '0x1' }]);
    await arrives();
    const window = await openWindow();
    await shows('Send this?');
    await press(window.user, 'Approve');
    await answer;
    window.unmount();
    await browser.open('/activity/1');
    const facts = await screen.findByText('App, by its own words');
    expect(facts.nextElementSibling?.textContent).toBe('swap.example');
  });
});

describe('the list of connected apps', () => {
  test('says what an app sees and when that ends, and lets the user change it', async () => {
    await browser.service.addAccount({});
    const app = await connect({ name: 'Swap', url: 'https://swap.example' });
    const { user } = await browser.open('/sites');
    const list = within(await screen.findByRole('region', { name: 'Apps outside this browser' }));
    await list.findByText('Swap');
    expect(main()).toContain(
      'Says it is swap.example. On Ethereum, Optimism, Base, since 15/01/2027.',
    );
    expect(main()).toContain('Ends on 22/01/2027, unless you approve something');
    await expectAccessible();

    await user.selectOptions(list.getByRole('combobox', { name: 'Account for Swap' }), 'Account 2');
    await waitFor(() => {
      expect(app.allowed?.namespaces['eip155']?.['accounts']?.[0]).toBe(`eip155:1:${SECOND}`);
    });
    await user.click(button('Disconnect Swap'));
    await list.findByText(/None\. Many apps/);
    await waitFor(() => {
      expect(app.allowed).toBeUndefined();
    });
  });

  test('says so if an app has not heard yet that it is connected', async () => {
    await propose();
    browser.walletConnect.relay.isSilent = true;
    const { service, inTurn } = browser;
    const request = await (await service.getSiteRequest({})).run(inTurn);
    await inTurn(() => service.acceptSiteRequest({ id: request?.id ?? '', choice: FIRST }));
    await browser.open('/sites');
    await screen.findByText(/It has not heard yet that you said yes/);
  });
});
