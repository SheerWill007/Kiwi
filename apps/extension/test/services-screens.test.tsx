import type { Token } from '@kiwi-wallet/blockchain-sdk';
import { act, cleanup, screen, within } from '@testing-library/react';
import { run as runAxe } from 'axe-core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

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
import { openKiwi } from './open-sites.ts';

vi.mock('../../../packages/wallet-core/src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (await import('./fast-key.ts')).fastKey,
}));

const ETHER = 10n ** 18n;
const ALICE = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const POISON = `${ALICE.slice(0, 6)}${'0'.repeat(32)}${ALICE.slice(-4)}`;
const USDC: Token = {
  address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  symbol: 'USDC',
  name: 'USD Coin',
  decimals: 6,
};

let browser: ReturnType<typeof openBrowser>;
const chain = () => browser.internet.chain(1);
const sees = (text: string | RegExp) => screen.findByText(text);
const main = () => document.querySelector('main')?.textContent ?? '';
const part = (name: string) => within(screen.getByRole('region', { name }));

beforeEach(async () => {
  browser = openBrowser();
  await browser.service.importPhrase({ phrase: PHRASE, password: PASSWORD });
  chain().give(FIRST, 2n * ETHER);
  chain().give(ALICE, ETHER);
  chain().addToken(USDC, { [FIRST]: 50_000_000n });
});
afterEach(async () => {
  await browser.finish();
  cleanup();
  vi.unstubAllGlobals();
});

const directly = <T,>(action: () => Promise<T>) => action();
const connect = async () => {
  const later = await browser.service.connectServices({ server: browser.server.address });
  await later.run(directly);
};

let block = 1000;
/** A payment as the server describes it. */
const payment = (change: object = {}) => ({
  chainId: 1,
  transaction: `0x${String(++block).padStart(64, '0')}`,
  block,
  time: new Date(browser.clock.now - 60_000).toISOString(),
  sender: ALICE,
  recipient: FIRST,
  token: null,
  amount: String(ETHER / 4n),
  ...change,
});

/** Accessibility problems that axe finds by itself. It cannot see colours here, so another test does that. */
const problems = async () => {
  const { violations } = await runAxe(document.body, {
    rules: { 'color-contrast': { enabled: false } },
  });
  return violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html ?? ''}`);
};

describe('the optional server', () => {
  test('is off, and says what it would learn before anything is sent', async () => {
    const { user } = await browser.open('/settings');
    expect(link(/^Optional server/).textContent).toContain('Off.');
    await user.click(link(/^Optional server/));
    await shows('Optional server');
    expect(main()).toContain('The address of the account you connect, and your IP address.');
    expect(await problems()).toEqual([]);
    expect(browser.server.asked).toEqual([]);

    await user.type(field('Server address'), 'https://kiwi.example');
    await user.click(button('Connect Account 1'));
    await sees(/^Kiwi asks kiwi\.example/);
    expect(await problems()).toEqual([]);
    await user.click(link('Back'));
    expect(link(/^Optional server/).textContent).toBe('Optional serverkiwi.example');
  });

  test.each([
    ['http://kiwi.example', /starts with https:\/\//],
    ['https://kiwi.example/path', 'Leave out everything after https://kiwi.example'],
    ['https://shop.example', 'This server does not answer. The rest of Kiwi works without it.'],
  ])('is not %s', async (address, message) => {
    const { user } = await browser.open('/services');
    await user.type(field('Server address'), address);
    await user.click(button(/^Connect/));
    await sees(message);
    expect(field('Server address').getAttribute('aria-invalid')).toBe('true');
    expect(await browser.service.getState({})).toMatchObject({ services: null });
  });

  test('is asked about another account only if the user wants that', async () => {
    await connect();
    await browser.service.addAccount({});
    const { user } = await browser.open('/services');
    expect(part('Account 2').getByText(/does not know that it is yours/)).toBeDefined();
    expect(screen.queryByRole('region', { name: 'Messages' })).toBeNull();
    await user.click(button('Connect it'));
    await sees(/This account is connected/);
    expect(browser.server.sessions.size).toBe(2);
    await user.click(button('Disconnect it and delete its data'));
    await sees(/does not know that it is yours/);
    expect(browser.server.sessions.size).toBe(1);
  });

  test('can be left, also when it is gone', async () => {
    await connect();
    const { user } = await browser.open('/services');
    browser.server.before.answer = () => {
      throw new TypeError('Failed to fetch');
    };
    await user.click(button('Disconnect and delete my data'));
    await sees('This server does not answer. The rest of Kiwi works without it.');
    await user.click(screen.getByRole('checkbox', { name: /^The server is gone/ }));
    await user.click(button('Disconnect and delete my data'));
    await screen.findByLabelText('Server address');
    expect(await browser.service.getState({})).toMatchObject({ services: null });
  });
});

describe('messages of the browser', () => {
  const choices = () =>
    part('Messages')
      .getAllByRole('checkbox')
      .map((box) => box.getAttribute('aria-checked'));

  const arePrepared = (expected: string[]) =>
    vi.waitFor(() => {
      expect(choices()).toEqual(expected);
    });

  test('have their place before the server has answered, so that nothing moves under the mouse', async () => {
    await connect();
    browser.messages.isAllowed = true;
    let answer = () => undefined;
    browser.server.before.answer = (question) =>
      question === 'GET account/notifications'
        ? new Promise<void>((resolve) => {
            answer = () => {
              resolve();
              return undefined;
            };
          })
        : undefined;
    await browser.open('/services');
    await screen.findByRole('group', { name: 'Tell me when' });
    const [first] = part('Messages').getAllByRole('checkbox');
    expect(first?.getAttribute('aria-disabled')).toBe('true');
    expect(choices()).toEqual(['false', 'false', 'false']);
    await vi.waitFor(() => {
      expect(browser.server.asked).toContain('GET account/notifications');
    });
    answer();
    await arePrepared(['true', 'true', 'true']);
    expect(first?.getAttribute('aria-disabled')).not.toBe('true');
  });

  test('come only after Chrome and the user have agreed', async () => {
    await connect();
    const { user } = await browser.open('/services');
    await user.click(await screen.findByRole('button', { name: 'Allow messages' }));
    await arePrepared(['true', 'true', 'true']);
    await user.click(screen.getByRole('checkbox', { name: 'A payment arrives' }));
    expect(choices()).toEqual(['false', 'true', 'true']);
    await browser.finish();
    expect([...browser.server.notifications.values()]).toEqual([
      { incoming: false, finished: true, approvals: true },
    ]);
    expect(await problems()).toEqual([]);
  });

  test('stay off if Chrome says no', async () => {
    await connect();
    browser.messages.willAllow = false;
    const { user } = await browser.open('/services');
    await user.click(await screen.findByRole('button', { name: 'Allow messages' }));
    await sees('Chrome does not let Kiwi do that.');
    expect(browser.server.notifications.size).toBe(0);
  });

  test('stay as they were if the server does not take a change', async () => {
    await connect();
    browser.messages.isAllowed = true;
    const { user } = await browser.open('/services');
    await arePrepared(['true', 'true', 'true']);
    browser.server.before.answer = () => {
      throw new TypeError('Failed to fetch');
    };
    await user.click(screen.getByRole('checkbox', { name: 'A payment arrives' }));
    await sees('The server did not take this. Please try again.');
    expect(choices()).toEqual(['true', 'true', 'true']);
  });
});

describe('names on all devices', () => {
  test('are shared once the user turns that on, and until they turn it off', async () => {
    await connect();
    const { user } = await browser.open('/services');
    const names = () => part('Names on all your devices');
    await user.click(names().getByRole('button', { name: 'Turn it on' }));
    await sees(/^Last checked on/);
    // First it asks what the others have, and then it sends its own.
    await vi.waitFor(() => {
      expect(browser.server.metadata.size).toBe(1);
    });
    expect(await problems()).toEqual([]);

    browser.server.before.answer = () => {
      throw new TypeError('Failed to fetch');
    };
    await user.click(names().getByRole('button', { name: 'Check now' }));
    await sees('This server does not answer. The rest of Kiwi works without it.');
    browser.server.before.answer = () => undefined;

    await user.click(names().getByRole('button', { name: /^Stop on all devices/ }));
    await screen.findByRole('button', { name: 'Turn it on' });
    expect(browser.server.metadata.size).toBe(0);
  });

  test('catch up whenever a page of the open wallet appears', async () => {
    await connect();
    await (await browser.service.startSync({})).run(directly);
    browser.server.asked.length = 0;
    await browser.open();
    await vi.waitFor(() => {
      expect(browser.server.asked).toContain('GET metadata');
    });
  });
});

describe('what things are worth', () => {
  const updatedAt = '2027-01-01T12:00:00Z';
  beforeEach(() => {
    browser.server.shown.prices = [
      { chainId: 1, token: null, usd: '3000.5', updatedAt },
      { chainId: 137, token: null, usd: '99999', updatedAt },
    ];
  });

  test('is not even mentioned without a server', async () => {
    await browser.open();
    await sees('50');
    expect(main()).not.toMatch(/\$|price/i);
  });

  test('is shown, but never guessed', async () => {
    await connect();
    await browser.open();
    await sees('At least $6,001.00 on Ethereum');
    expect(part('Tokens').getByText('Price unavailable')).toBeDefined();

    browser.server.shown.prices.push({
      chainId: 1,
      token: USDC.address,
      usd: '1.0001',
      updatedAt,
    });
    cleanup();
    await browser.open();
    await sees('$6,051.00 on Ethereum');
    expect(part('Tokens').getByText('$50.00')).toBeDefined();
  });

  test('is unknown if the server does not answer, and money can still be sent', async () => {
    await connect();
    browser.server.before.answer = () => {
      throw new TypeError('Failed to fetch');
    };
    await browser.open();
    expect(await screen.findAllByText('Price unavailable')).toHaveLength(2);
    expect(screen.getByText('50')).toBeDefined();
    expect(button('Lock')).toBeDefined();
  });

  test('is nothing for test money', async () => {
    await connect();
    await browser.service.selectNetwork({ chainId: 11155111 });
    await browser.open();
    await sees('Test money, worth nothing');
    await browser.finish();
    expect(main()).not.toMatch(/\$|unavailable/);
  });

  test('is part of the last look before sending', async () => {
    await connect();
    const { user } = await browser.open('/send');
    await user.type(field('To'), ALICE);
    await user.type(field('Amount'), '1.5');
    await user.click(button('Continue'));
    await shows('Check this before you send');
    await sees('$4,500.75');
    expect(main()).toMatch(/About 0\.000021 ETH.*\$0\.0\d/);
  });
});

describe('payments that arrive', () => {
  beforeEach(connect);

  test('are in the same list as what Kiwi sent, and nothing is there twice', async () => {
    const { user } = await browser.open('/send');
    await user.type(field('To'), ALICE);
    await user.type(field('Amount'), '1');
    await user.click(button('Continue'));
    await shows('Check this before you send');
    await user.click(button('Send now'));
    await shows('Sending 1 ETH');
    const [sent] = await browser.service.getActivity({});
    browser.server.shown.transfers = [
      payment({ transaction: sent?.hash, sender: FIRST, recipient: ALICE }),
      payment(),
      payment({ sender: null, transaction: null, amount: String(ETHER) }),
    ];
    cleanup();
    await browser.open('/activity');
    await sees('+0.25 ETH');
    const rows = screen.getAllByRole('listitem').map(({ textContent }) => textContent);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/^1 ETH/);
    expect(rows[2]).toContain('+1 ETHFrom a contract');
    expect(main()).toMatch(/Everything on Ethereum since \d\d\/\d\d\/\d{4}\./);
    expect(await problems()).toEqual([]);
  });

  test('are also shown if they came with something that Kiwi sent', async () => {
    const { prepareTransfer, approve } = browser.service;
    const review = await (
      await prepareTransfer({ to: ALICE, token: '', amount: '1' })
    ).run(directly);
    const hash = await (await approve({ id: review.id })).run(directly);
    // An app that swaps something pays in the same transaction.
    const token = { ...USDC, isVerified: true };
    browser.server.shown.transfers = [payment({ transaction: hash, token, amount: '7000000' })];
    await browser.open('/activity');
    await sees('+7 USDC');
    expect(screen.getByText('1 ETH')).toBeDefined();
  });

  test('open in place, without an address in the history of the browser', async () => {
    browser.server.shown.transfers = [payment()];
    const { user } = await browser.open('/activity');
    await user.click(await sees('+0.25 ETH'));
    expect(screen.getByRole('region', { name: 'From' }).textContent).toBe(`From${ALICE}`);
    expect(window.location.hash).toBe('#/activity');
    expect(button('Copy transaction ID')).toBeDefined();
  });

  test('warn about somebody who only looks familiar', async () => {
    await browser.service.addAccount({});
    await browser.service.selectAccount({ address: FIRST });
    const second = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
    const sender = `${second.slice(0, 6)}${'0'.repeat(32)}${second.slice(-4)}`;
    browser.server.shown.transfers = [payment({ sender })];
    await browser.open('/activity');
    await sees('Be careful');
    expect(main()).toContain('looks like 0x709979…dc79C8, which you know, but it is another one.');
    expect(POISON).not.toBe(ALICE);
  });

  test('load in pages, and nothing older is shown before its turn', async () => {
    const { prepareTransfer, approve } = browser.service;
    const review = await (
      await prepareTransfer({ to: ALICE, token: '', amount: '1' })
    ).run(directly);
    await (await approve({ id: review.id })).run(directly);
    browser.clock.now += 2 * 86_400_000;
    await browser.service.unlock({ password: PASSWORD });
    const [newer, older] = [
      payment({ amount: String(3n * ETHER) }),
      payment({
        amount: String(5n * ETHER),
        time: new Date(browser.clock.now - 86_400_000).toISOString(),
      }),
    ];
    browser.server.shown.transfers = [newer];
    browser.server.shown.next = 'older';
    const { user } = await browser.open('/activity');
    await sees('+3 ETH');
    expect(screen.queryByText('1 ETH')).toBeNull();
    browser.server.shown.transfers = [older];
    browser.server.shown.next = null;
    await user.click(button('Show older ones'));
    await sees('+5 ETH');
    expect(
      screen.getAllByRole('listitem').map((row) => /^\S+ ETH/.exec(row.textContent)?.[0]),
    ).toEqual(['+3 ETH', '+5 ETH', '1 ETH']);
    expect(screen.queryByRole('button', { name: 'Show older ones' })).toBeNull();
  });

  test('are missing if the server does not answer, and the page says so', async () => {
    browser.server.before.answer = () => {
      throw new TypeError('Failed to fetch');
    };
    await browser.open('/activity');
    await sees('The server does not answer. Payments that arrived may be missing here.');
  });

  test('show up while somebody waits for one', async () => {
    await browser.open('/receive');
    await sees('Nothing yet. This page notices when something does.');
    browser.server.shown.transfers = [payment()];
    await act(async () => {
      for (const watcher of browser.watchers) watcher();
      await browser.finish();
    });
    await sees('+0.25 ETH');
  });
});

describe('what the other devices are connected with', () => {
  const APP = 'https://app.example';
  /** Another browser with the same wallet, connected with a website and an app. */
  async function openOther() {
    const other = await openKiwi({
      hasWalletConnect: true,
      server: browser.server,
      name: 'Brave on a Mac',
    });
    await other.tell('connectServices', { server: browser.server.address });
    await other.tell('startSync', {});
    await other.tell('addAccount', {});
    const second = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
    await other.tell('addImportedAccount', { privateKey: '46'.repeat(32) });
    const state = await other.tell('getState', {});
    const imported = state.status === 'unlocked' ? state.accounts.at(-1)?.address : undefined;
    await other.connect(other.visit(APP), imported);
    other.clock.now += 1000;
    await other.link({ name: 'Swap', url: 'https://swap.example' }, second);
    return other;
  }
  const startSync = async () => {
    await connect();
    await (await browser.service.startSync({})).run(directly);
  };

  test('can be ended from here, and says when that happens', async () => {
    const other = await openOther();
    await startSync();
    const { user } = await browser.open('/sites');
    await sees('On your other devices');
    const device = part('Brave on a Mac');
    expect(device.getByRole('heading').textContent).toMatch(/^Brave on a Mac, as of \d\d\//);
    const [app, site] = device.getAllByRole('listitem').map(({ textContent }) => textContent);
    expect(app).toMatch(/^SwapSays it is swap\.example\. Sees Account 2, since /);
    expect(site).toMatch(/^app\.exampleSees an account that is only there, since /);
    expect(await problems()).toEqual([]);

    await user.click(device.getByRole('button', { name: 'Disconnect app.example' }));
    await sees(/Ends as soon as that device is unlocked\.$/);
    expect(device.queryByRole('button', { name: 'Disconnect app.example' })).toBeNull();
    expect(device.getByRole('button', { name: 'Disconnect Swap' })).toBeDefined();
    await other.tell('syncNow', {});
    expect(await other.tell('getSites', {})).toEqual([]);
  });

  test('is not there for somebody who exchanges nothing, and nobody asks the server', async () => {
    await openOther();
    await connect();
    await browser.open('/sites');
    await sees(/To connect one, look for/);
    expect(screen.queryByText('On your other devices')).toBeNull();
    expect(browser.requests).not.toContain('getOtherDevices');
  });

  test('is unknown while the server does not answer', async () => {
    await startSync();
    browser.server.before.answer = () => Promise.reject(new TypeError('Failed to fetch'));
    await browser.open('/sites');
    await sees(/Kiwi can’t say what your other devices are connected with/);
  });

  test('is one click away from the permissions that stay', async () => {
    const { user } = await browser.open('/sites');
    await sees(/Disconnecting does not take back a permission/);
    await user.click(link('See what you gave'));
    await shows('Permissions you gave');
  });
});

describe('permissions to spend a token', () => {
  const approval = {
    chainId: 1,
    token: { ...USDC, isVerified: true },
    spender: ALICE,
    amount: '25000000',
    isUnlimited: false,
    approvedAt: '2027-01-01T12:00:00Z',
  };

  test('are listed, and can be taken back', async () => {
    await connect();
    browser.server.shown.approvals = [approval];
    const { user } = await browser.open('/settings');
    await user.click(screen.getByRole('link', { name: /^Permissions you gave/ }));
    await sees('Up to 25 USDC in total, since 01/01/2027');
    await sees(/The server knows what you allowed since/);
    expect(await problems()).toEqual([]);
    await user.click(button('Take it back: USDC, 0x3C44Cd…4293BC'));
    await shows('Take back this permission');
    expect(screen.getByRole('region', { name: 'May no longer spend your USDC' })).toBeDefined();
    expect(await problems()).toEqual([]);
    await user.click(button('Take it back'));
    await shows('Permission for USDC');
    expect(screen.getByRole('region', { name: 'Taken back from' }).textContent).toContain(ALICE);
    expect(chain().waiting()).toHaveLength(1);
    await user.click(link('Back'));
    await sees('Permission for USDC');
    expect(main()).toContain('Taken back from 0x3C44Cd…4293BC');
  });

  test('on another network need that network first', async () => {
    await connect();
    browser.server.shown.approvals = [{ ...approval, chainId: 137, isUnlimited: true }];
    const { user } = await browser.open('/permissions');
    await sees(/^All of it, now and later/);
    expect(screen.queryByRole('button', { name: /^Take it back/ })).toBeNull();
    await user.click(button('Switch to Polygon'));
    await screen.findByRole('button', { name: /^Take it back/ });
    expect(heading()).toBe('Permissions you gave');
  });

  test('need the server', async () => {
    await browser.open('/permissions');
    await sees(/A blockchain has no list of them. The optional server can keep one./);
    expect(link('See what that is')).toBeDefined();
  });
});

test('everything on all networks comes with its share, the largest first', async () => {
  await connect();
  browser.server.shown.holdings = [
    { chainId: 137, token: null, symbol: 'POL', decimals: 18, amount: String(ETHER), usd: '0.05' },
    { chainId: 11155111, token: null, symbol: 'ETH', decimals: 18, amount: '5', usd: null },
    { chainId: 1, token: null, symbol: 'ETH', decimals: 18, amount: String(ETHER), usd: '9.45' },
    { chainId: 1, token: USDC.address, symbol: '', decimals: 6, amount: '3000000', usd: '3' },
  ];
  const { user } = await browser.open();
  await user.click(await screen.findByRole('link', { name: 'All networks' }));
  await sees('$12.50');
  const rows = screen.getAllByRole('listitem').map(({ textContent }) => textContent);
  expect(rows).toEqual([
    'ETH Ethereum$9.451 ETH76%',
    'USDC Ethereum$3.003 USDC24%',
    'POL Polygon$0.051 POLLess than 1%',
    'ETH SepoliaWorth nothing0.000000000000000005 ETH',
  ]);
  expect(await problems()).toEqual([]);
});

test('the lists of others help to find a token, and its contract says what it is', async () => {
  await connect();
  const found = { address: ALICE, symbol: 'NEWS', name: 'News', decimals: 18, isVerified: false };
  browser.server.shown.tokens = [{ ...found, list: 'Uniswap Labs Default' }];
  chain().addToken({ ...USDC, address: ALICE, symbol: 'REAL', name: 'What it really is' });
  const { user } = await browser.open('/tokens');
  await user.type(field('Find a token'), 'news');
  const lists = await screen.findByRole('region', { name: 'On other lists' });
  expect(lists.textContent).toContain('Uniswap Labs Default');
  expect(await problems()).toEqual([]);
  await user.click(within(lists).getByRole('button'));
  await user.click(button('Look up this token'));
  await sees('REAL');
  await user.click(button('Add REAL'));
  await browser.finish();
  expect((await browser.service.getTokens({})).at(-1)).toMatchObject({ symbol: 'REAL' });
});
