import type { Token } from '@kiwi-wallet/blockchain-sdk';
import { act, cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { useWallet } from '../src/app/wallet.ts';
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

const ETHER = 10n ** 18n;
const ALICE = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const SECOND = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const USDC: Token = {
  address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  symbol: 'USDC',
  name: 'USD Coin',
  decimals: 6,
};
const FAKE = { ...USDC, address: '0x5FbDB2315678afecb367f032d93F642f64180aa3' } as const;

let browser: ReturnType<typeof openBrowser>;
const chain = () => browser.internet.chain(1);

beforeEach(async () => {
  browser = openBrowser();
  await browser.service.importPhrase({ phrase: PHRASE, password: PASSWORD });
  chain().give(FIRST, 5_432_109_876_543_210_000n);
  chain().give(ALICE, ETHER);
  chain().addToken(USDC, { [FIRST]: 1_234_567_890n });
});
afterEach(async () => {
  await browser.finish();
  cleanup();
  vi.unstubAllGlobals();
});

const sees = (text: string | RegExp) => screen.findByText(text);
const main = () => document.querySelector('main')?.textContent ?? '';

/** Fills in the form and goes on to the page where everything is shown once more. */
async function prepare(to: string, amount: string, path = '/send') {
  const opened = await browser.open(path);
  await opened.user.type(field('To'), to);
  await opened.user.type(field('Amount'), amount);
  await opened.user.click(button('Continue'));
  return opened;
}
async function sendToAlice(amount = '1.5') {
  const opened = await prepare(ALICE, amount);
  await shows('Check this before you send');
  await opened.user.click(button('Send now'));
  await shows(`Sending ${amount} ETH`);
  return opened;
}

describe('the start page', () => {
  test('shows what the account in use owns, and nothing else', async () => {
    await browser.open();
    await sees('5.4321');
    const tokens = screen.getByRole('region', { name: 'Tokens' });
    expect(within(tokens).getAllByRole('listitem')).toHaveLength(1);
    expect(tokens.textContent).toContain('1,234.5678');
    // The exact amounts are one gesture away.
    expect(screen.getByTitle('5.43210987654321')).toBeDefined();
  });

  test('says when it does not know, instead of showing zero', async () => {
    browser.internet.disconnect();
    await browser.open();
    expect(await screen.findAllByText('Unknown')).toHaveLength(2);
    expect(main()).not.toContain('0 ETH');
  });

  test('follows the account and the network', async () => {
    await browser.service.addAccount({});
    chain().give(SECOND, 2n * ETHER);
    browser.internet.chain(10).give(SECOND, 7n * ETHER);
    const { user } = await browser.open();
    await sees('2');
    await user.click(await screen.findByRole('link', { name: /^Network: Ethereum/ }));
    await user.click(button(/^Optimism/));
    await sees('7');
    await user.click(link(/^Account 2/));
    await user.click(button(/^Account 1/));
    await sees('0');
  });

  test('never shows the balance of one network under the name of another', async () => {
    let answer: (balance: string) => void = () => undefined;
    const slow = new Promise<string>((resolve) => (answer = resolve));
    browser.internet.chain(10).answers['eth_getBalance'] = () => slow;
    await browser.open();
    await sees('5.4321');
    // Another window switches to a network whose server takes its time.
    await act(() => browser.service.selectNetwork({ chainId: 10 }));
    await screen.findByRole('link', { name: 'Network: Optimism, connected' });
    expect(main()).not.toContain('5.4321');
    answer('0x0');
    await sees('0');
  });

  test('opens a tab to send, because a popup closes too easily', async () => {
    await browser.open('/', 'popup');
    expect(link('Send').getAttribute('href')).toBe('wallet.html#/send');
  });
});

describe('sending', () => {
  test('shows everything once more, sends it, and follows it', async () => {
    const { user } = await prepare(ALICE, '1.5');
    await shows('Check this before you send');
    // The whole address, the network, the exact amount and the fee.
    for (const text of [ALICE.slice(2), '1.5 ETH', 'Ethereum', 'Account 1', 'About 0.000021 ETH']) {
      expect(main()).toContain(text);
    }
    expect(main()).toMatch(/not sent anything to this address before/);
    expect(chain().waiting()).toEqual([]);

    await user.click(button('Send now'));
    await shows('Sending 1.5 ETH');
    await sees(/Waiting for a block/);
    expect(chain().waiting()).toHaveLength(1);

    chain().mine(3);
    await user.click(link('Back'));
    await user.click(await screen.findByRole('link', { name: /1\.5 ETH.*Confirmed/ }));
    await shows('Sent 1.5 ETH');
    await sees('Confirmed, 4 blocks deep');
    expect(main()).toContain('0.000021 ETH');
    // Neither the address of the page nor its title say anything about the user.
    expect(window.location.hash).toBe('#/activity/1');
    expect(document.title).toBe('Transaction | Kiwi Wallet');
  });

  test('works for tokens, and for everything there is', async () => {
    const { user } = await browser.open('/send');
    await screen.findByRole('option', { name: 'USDC, you have 1,234.5678' });
    await user.selectOptions(screen.getByRole('combobox'), USDC.address);
    await user.type(field('To'), ALICE);
    await user.click(button('All'));
    await user.click(button('Continue'));
    await shows('Check this before you send');
    expect(main()).toContain('1234.56789 USDC');
  });

  test.each([
    ['To', ALICE.replace('CdDd', 'cdDd'), '1', /typing mistake/],
    ['To', 'alice.eth', '1', /can’t look up names/],
    ['Amount', ALICE, '1,5', /Use a dot for decimals/],
    ['Amount', ALICE, '6', /You have 5\.43210987654321 ETH/],
    ['Amount', ALICE, '5.43210987654321', /You need about .* ETH more to pay the fee/],
  ])('says next to "%s" what is wrong with %s and %s', async (label, to, amount, message) => {
    await prepare(to, amount);
    await sees(message);
    expect(document.activeElement).toBe(field(label));
    expect(heading()).toBe('Send on Ethereum');
  });

  test('offers addresses that the user knows', async () => {
    await browser.service.addAccount({});
    await browser.service.selectAccount({ address: FIRST });
    const { user } = await browser.open('/send');
    await user.click(button('Account 2'));
    expect(field('To').value).toBe(SECOND);
  });

  test('says why the network did not take it', async () => {
    chain().refusal.message = 'insufficient funds for gas * price + value';
    const { user } = await prepare(ALICE, '1');
    await shows('Check this before you send');
    await user.click(button('Send now'));
    await shows('Not sent: 1 ETH');
    expect(main()).toMatch(/you paid nothing.*not enough in the account/);
  });

  test('keeps the summary in view until it is sent', async () => {
    let finish: () => void = () => undefined;
    const isSlow = new Promise<void>((resolve) => (finish = resolve));
    const accept = chain().answers['eth_sendRawTransaction'] as (raw: unknown) => unknown;
    chain().answers['eth_sendRawTransaction'] = (raw: unknown) => isSlow.then(() => accept(raw));
    const { user } = await prepare(ALICE, '1');
    await shows('Check this before you send');
    await user.click(button('Send now'));
    await screen.findByRole('button', { name: 'Sending…' });
    expect(heading()).toBe('Check this before you send');
    finish();
    await shows('Sending 1 ETH');
  });

  test('says when the summary is out of date, and keeps what was typed', async () => {
    const { user } = await browser.open('/send');
    await screen.findByRole('option', { name: /^USDC/ });
    await user.selectOptions(screen.getByRole('combobox'), USDC.address);
    await user.type(field('To'), ALICE);
    await user.type(field('Amount'), '12.5');
    await user.click(button('Continue'));
    await shows('Check this before you send');
    browser.clock.now += 5 * 60_000;
    await user.click(button('Send now'));
    await sees('This is out of date. Please start again.');
    expect(chain().waiting()).toEqual([]);

    await user.click(link('Back'));
    await screen.findByRole('option', { name: /^USDC/ });
    expect(field('To').value).toBe(ALICE);
    expect(field('Amount').value).toBe('12.5');
    expect(screen.getByRole<HTMLSelectElement>('combobox').value).toBe(USDC.address);
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Send now' }));
    await shows('Sending 12.5 USDC');
  });

  test('starts empty again after somebody went back to the start', async () => {
    const { user } = await prepare(ALICE, '1');
    await shows('Check this before you send');
    await user.click(link('Back'));
    await user.click(link('Back'));
    await user.click(link('Send'));
    expect(field('To').value).toBe('');
  });

  test('starts empty again after another window switched to another network', async () => {
    await prepare(ALICE, '1');
    await shows('Check this before you send');
    await act(() => browser.service.selectNetwork({ chainId: 10 }));
    await shows('Send on Optimism');
    expect(field('To').value).toBe('');
    expect(field('Amount').value).toBe('');
  });

  test('happens once, even if the browser stops the service worker before it answers', async () => {
    const { user } = await prepare(ALICE, '1');
    await shows('Check this before you send');
    browser.loseAnswer('approve');
    browser.loseAnswer('getActivity');
    await user.click(button('Send now'));
    await shows('Sending 1 ETH');
    expect(chain().waiting()).toHaveLength(1);
  });

  test('needs something to check first', async () => {
    await browser.open('/send/review');
    await shows('Send on Ethereum');
  });

  test('forgets what was prepared when the wallet locks', async () => {
    await prepare(ALICE, '1');
    await shows('Check this before you send');
    await act(() => browser.service.lock({}));
    await shows('Unlock Kiwi');
    expect(useWallet.getState()).toMatchObject({ review: undefined, wish: undefined });
    expect(browser.memory).toEqual({});
  });
});

describe('a dangerous transfer', () => {
  test('to a look-alike needs a second yes, and shows the address it imitates', async () => {
    const { user } = await sendToAlice();
    chain().mine();
    await user.click(link('Back'));
    await screen.findByRole('link', { name: /Confirmed/ });
    cleanup();

    const lookalike = `0x3c44cd${'0'.repeat(30)}93bc`;
    chain().give(lookalike, 1n);
    const again = await prepare(lookalike, '1');
    await shows('Check this before you send');
    expect(main()).toMatch(/looks like one you know, but it is another one/);
    expect(main()).toContain(ALICE.slice(2));

    await again.user.click(button('Send now'));
    await sees(/tick the box first/);
    expect(chain().waiting()).toEqual([]);
    await again.user.click(screen.getByRole('checkbox'));
    await again.user.click(button('Send now'));
    await shows('Sending 1 ETH');
  });

  test('to the contract of a token says that the money is lost', async () => {
    await prepare(USDC.address, '1');
    await shows('Check this before you send');
    expect(main()).toMatch(/address of a token itself.*lost/);
    expect(screen.getByRole('checkbox')).toBeDefined();
  });
});

describe('a waiting transfer', () => {
  test('can be made faster', async () => {
    const { user } = await sendToAlice();
    await user.click(button('Make it faster'));
    await shows('Send it again, faster');
    expect(main()).toContain('1.5 ETH');
    await user.click(button('Send with the higher fee'));
    await shows('Sending 1.5 ETH');
    chain().mine();
    await user.click(link('Back'));
    await screen.findByRole('link', { name: /Confirmed/ });
    expect(screen.getAllByRole('link', { name: /1\.5 ETH/ })).toHaveLength(2);
    expect(screen.getByRole('link', { name: /Replaced/ })).toBeDefined();
  });

  test('can be cancelled', async () => {
    const { user } = await sendToAlice();
    await user.click(button('Cancel it'));
    await shows('Cancel this transfer');
    await user.click(button('Cancel the transfer'));
    await shows('Cancellation');
    chain().mine();
    expect(chain().balance(ALICE)).toBe(ETHER);
  });

  test('cannot be cancelled any more once it is through', async () => {
    const { user } = await sendToAlice();
    chain().mine();
    await user.click(button('Cancel it'));
    await shows('Sent 1.5 ETH');
    expect(screen.queryByRole('button', { name: 'Cancel it' })).toBeNull();
  });
});

describe('tokens', () => {
  test('can be found, hidden and shown again', async () => {
    const { user } = await browser.open('/tokens');
    await screen.findByRole('checkbox', { name: /^USDC/ });
    await user.type(field('Find a token'), 'usd coin');
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    await user.click(screen.getByRole('checkbox'));
    await act(() => browser.finish());
    await user.click(link('Back'));
    await sees('None of the tokens in your list.');
  });

  test('that nobody knows are added by address, with a warning', async () => {
    chain().addToken({ ...FAKE, symbol: 'NEW', name: 'New token' }, { [FIRST]: 5_000_000n });
    const { user } = await browser.open('/tokens');
    await user.type(field('Find a token'), FAKE.address);
    await user.click(await screen.findByRole('button', { name: 'Look up this token' }));
    await sees(/Anybody can make a token with any name/);
    await user.click(button('Add NEW'));
    await user.click(await screen.findByRole('link', { name: 'Back' }));
    const tokens = await screen.findByRole('region', { name: 'Tokens' });
    await within(tokens).findByText('Unverified');
  });

  test('with a stolen name are called out before they are added', async () => {
    chain().addToken(FAKE, { [FIRST]: 5_000_000n });
    const { user } = await browser.open('/tokens');
    await user.type(field('Find a token'), FAKE.address);
    await user.click(await screen.findByRole('button', { name: 'Look up this token' }));
    await sees('This is not the real USDC. Somebody gave this token the same name.');
  });

  test('that do not exist are not added', async () => {
    const { user } = await browser.open('/tokens');
    await user.type(field('Find a token'), ALICE);
    await user.click(await screen.findByRole('button', { name: 'Look up this token' }));
    await sees('There is no token at this address on this network.');
  });
});

test('receiving shows the address and names the network', async () => {
  const { user } = await browser.open('/receive');
  expect(heading()).toBe('Receive on Ethereum');
  expect(screen.getByRole('img', { name: 'The address as a QR code' })).toBeDefined();
  expect(main()).toContain(FIRST.slice(2));
  expect(screen.getByRole('note').textContent).toContain(
    'Ask the sender to use the network Ethereum',
  );
  await user.click(button('Copy address'));
  await sees('Copied');
  expect(await navigator.clipboard.readText()).toBe(FIRST);
});
