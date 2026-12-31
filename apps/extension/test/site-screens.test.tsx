import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { encodeFunctionData, erc20Abi, type Hex, padHex, parseAbi, toHex } from 'viem';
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

vi.mock('../../../packages/wallet-core/src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (await import('./fast-key.ts')).fastKey,
}));

const APP = 'https://app.example';
const OTHER = 'https://other.example';
const SECOND = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const ROUTER = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const ALICE = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const ETHER = 10n ** 18n;
const MOST = 2n ** 256n - 1n;

let browser: ReturnType<typeof openBrowser>;
const chain = () => browser.internet.chain(1);
const main = () => document.querySelector('main')?.textContent ?? '';
const sees = (text: string | RegExp) => screen.findByText(text);

beforeEach(async () => {
  browser = openBrowser();
  await browser.service.importPhrase({ phrase: PHRASE, password: PASSWORD });
  chain().give(FIRST, 5n * ETHER);
});
afterEach(async () => {
  await browser.finish();
  cleanup();
  vi.unstubAllGlobals();
});

/** Opens the window that shows what websites want. */
const openWindow = () => browser.open('/', 'request');
/** The button for yes works a moment after it has appeared. */
const ready = (name: string) =>
  waitFor(() => {
    expect(button(name).getAttribute('aria-disabled')).toBeNull();
  });
async function press(user: Awaited<ReturnType<typeof openWindow>>['user'], name: string) {
  await ready(name);
  await user.click(button(name));
}
/** Connects a website without looking at the screen for it. */
async function connect(origin = APP, account = FIRST) {
  await browser.askAs(origin, 'eth_requestAccounts');
  const { service, inTurn } = browser;
  const request = await (await service.getSiteRequest({})).run(inTurn);
  await (await service.acceptSiteRequest({ id: request?.id ?? '', choice: account })).run(inTurn);
}
const approve = (amount: bigint, spender = ROUTER) =>
  encodeFunctionData({
    abi: erc20Abi,
    functionName: 'approve',
    args: [spender as typeof ROUTER, amount],
  });
/** Accessibility problems that axe finds by itself. It cannot see colours here, so another test does that. */
async function expectAccessible() {
  const { violations } = await axe.run(document.body, {
    rules: { 'color-contrast': { enabled: false } },
  });
  expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([]);
}

describe('the question whether to connect', () => {
  test('names the website and the account, and does what the user says', async () => {
    await browser.service.addAccount({});
    await browser.service.selectAccount({ address: FIRST });
    const answer = await browser.askAs(APP, 'eth_requestAccounts');
    const { user } = await openWindow();
    await shows('Connect this website?');
    expect(main()).toContain('app.example');
    expect(main()).toContain('It starts on Ethereum.');
    // The network and the settings of the wallet are not what this is about.
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /Account 1/ }).checked).toBe(true);
    await expectAccessible();

    await user.click(screen.getByRole('radio', { name: /Account 2/ }));
    await press(user, 'Connect');
    await waitFor(() => {
      expect(answer()).toMatchObject({ result: [SECOND] });
    });
    // Nothing else is waiting, so the window closes by itself.
    await waitFor(() => {
      expect(browser.closed).toHaveBeenCalled();
    });
  });

  test('cannot be answered by accident, right when it appears', async () => {
    const answer = await browser.askAs(APP, 'eth_requestAccounts');
    const { user } = await openWindow();
    await shows('Connect this website?');
    expect(button('Connect').getAttribute('aria-disabled')).toBe('true');
    await user.dblClick(button('Connect'));
    expect(browser.requests).not.toContain('acceptSiteRequest');

    // Another window was in front of it for a moment.
    await ready('Connect');
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    fireEvent.blur(window);
    // Not even after a while, as long as the other window is there.
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
    await user.click(button('Connect'));
    expect(browser.requests).not.toContain('acceptSiteRequest');
    hasFocus.mockReturnValue(true);
    fireEvent.focus(window);
    await user.click(button('Connect'));
    expect(browser.requests).not.toContain('acceptSiteRequest');
    await press(user, 'Connect');
    await waitFor(() => {
      expect(answer()).toMatchObject({ result: [FIRST] });
    });
  });

  test('can be answered with no, and a website that insists can be silenced', async () => {
    const first = await browser.askAs(APP, 'eth_requestAccounts');
    const { user } = await openWindow();
    await shows('Connect this website?');
    expect(screen.queryByRole('button', { name: /ignore it/ })).toBeNull();
    await user.click(button('Reject'));
    await waitFor(() => {
      expect(first()).toMatchObject({ error: { code: 4001 } });
    });
    const second = await browser.askAs(APP, 'eth_requestAccounts');
    await user.click(
      await screen.findByRole('button', { name: 'Reject, and ignore it for an hour' }),
    );
    await waitFor(() => {
      expect(second()).toMatchObject({ error: { code: 4001 } });
    });
    const { shown } = browser.windows.notes;
    await browser.askAs(APP, 'eth_requestAccounts');
    expect(browser.windows.notes.shown).toBe(shown);
  });

  test('comes one website after the other', async () => {
    await browser.askAs(APP, 'eth_requestAccounts');
    const answer = await browser.askAs(OTHER, 'eth_requestAccounts');
    const { user } = await openWindow();
    await sees('1 more waiting after this');
    await press(user, 'Connect');
    await sees('other.example');
    // The next one also needs its moment.
    expect(button('Connect').getAttribute('aria-disabled')).toBe('true');
    expect(browser.closed).not.toHaveBeenCalled();
    await user.click(button('Reject'));
    await waitFor(() => {
      expect(answer()).toMatchObject({ error: { code: 4001 } });
    });
  });

  test('comes after unlocking, and the user knows why they should', async () => {
    await browser.service.lock({});
    await browser.askAs(APP, 'eth_requestAccounts');
    const { user } = await openWindow();
    await shows('Unlock Kiwi');
    expect(main()).toContain('app.example is asking for something.');
    await expectAccessible();
    await user.type(field('Password'), PASSWORD);
    await user.click(button('Unlock'));
    await shows('Connect this website?');
  });

  test('comes after making a wallet, if there is none', async () => {
    await browser.service.eraseWallet({});
    await browser.askAs(APP, 'eth_requestAccounts');
    await openWindow();
    await shows('A wallet only you can open');
    expect(link('Create a wallet').getAttribute('target')).toBe('_blank');
  });
});

describe('a message', () => {
  beforeEach(() => connect());

  test('is shown completely and signed', async () => {
    const answer = await browser.askAs(APP, 'personal_sign', [toHex('Hello\n  Kiwi'), FIRST]);
    const { user } = await openWindow();
    await shows('Sign this message?');
    const text = within(screen.getByRole('region', { name: 'The message' }));
    expect(text.getByText(/Hello/).textContent).toBe('Hello\n  Kiwi');
    expect(main()).toContain('Account 1');
    await expectAccessible();
    await press(user, 'Sign');
    await waitFor(() => {
      expect(answer()).toMatchObject({ result: expect.stringMatching(/^0x/) as unknown });
    });
  });

  test('that nobody can read is only signed after a second look', async () => {
    const hash = `0x${'c3'.repeat(32)}`;
    await browser.askAs(APP, 'personal_sign', [hash, FIRST]);
    const { user } = await openWindow();
    await sees(/This is no text/);
    expect(main()).toContain(hash);
    await press(user, 'Sign');
    await sees('If you are sure, tick the box first.');
    expect(browser.requests).not.toContain('acceptSiteRequest');
    await user.click(screen.getByRole('checkbox', { name: /I checked this/ }));
    await press(user, 'Sign');
    await waitFor(() => {
      expect(browser.closed).toHaveBeenCalled();
    });
  });

  test('that signs the user in somewhere else is called out', async () => {
    const text = `bank.example wants you to sign in with your Ethereum account:\n${FIRST}\n`;
    await browser.askAs(APP, 'personal_sign', [toHex(text), FIRST]);
    await openWindow();
    await sees(/This signs you in to bank\.example, but somebody else is asking/);
  });
});

describe('typed data', () => {
  beforeEach(() => connect());
  const EIP712Domain = [
    { name: 'name', type: 'string' },
    { name: 'verifyingContract', type: 'address' },
  ];
  const domain = { name: 'USD Coin', verifyingContract: USDC };

  test('is shown field by field', async () => {
    const data = {
      types: {
        EIP712Domain,
        Order: [
          { name: 'items', type: 'Item[]' },
          { name: 'note', type: 'string' },
        ],
        Item: [{ name: 'id', type: 'uint256' }],
      },
      primaryType: 'Order',
      domain,
      message: { items: [{ id: 5 }, { id: '6' }], note: '' },
    };
    const answer = await browser.askAs(APP, 'eth_signTypedData_v4', [FIRST, data]);
    const { user } = await openWindow();
    await shows('Sign this data?');
    const shown = screen.getByRole('region', { name: 'What it says' }).textContent;
    expect(shown).toContain('items 1. id 52. id 6note (empty)');
    expect(main()).toContain(USDC);
    await sees(/not what somebody can do with it/);
    await sees(/does not say which network/);
    await expectAccessible();
    await press(user, 'Sign');
    await waitFor(() => {
      expect(answer()).toMatchObject({ result: expect.stringMatching(/^0x/) as unknown });
    });
  });

  test('that lets somebody spend a token looks like a permission, not like a form', async () => {
    chain().install(ROUTER, {});
    const data = {
      types: {
        EIP712Domain,
        Permit: ['owner', 'spender']
          .map((name) => ({ name, type: 'address' }))
          .concat(['value', 'nonce', 'deadline'].map((name) => ({ name, type: 'uint256' }))),
      },
      primaryType: 'Permit',
      domain,
      message: { owner: FIRST, spender: ROUTER, value: MOST.toString(), nonce: 0, deadline: 1 },
    };
    await browser.askAs(APP, 'eth_signTypedData_v4', [FIRST, data]);
    const { user } = await openWindow();
    await shows('Let somebody spend a token?');
    await sees('All your USDC');
    await sees(/take all your USDC, now and at any time later/);
    await expectAccessible();
    await user.click(screen.getByRole('checkbox', { name: /I checked this/ }));
    await press(user, 'Allow');
    await waitFor(() => {
      expect(browser.closed).toHaveBeenCalled();
    });
  });
});

describe('a payment by signature', () => {
  beforeEach(() => connect());
  const pay = (kind: string, change: object = {}) => ({
    types: {
      EIP712Domain: [
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      [kind]: ['from', 'to']
        .map((name) => ({ name, type: 'address' }))
        .concat(
          ['value', 'validAfter', 'validBefore'].map((name) => ({ name, type: 'uint256' })),
          [{ name: 'nonce', type: 'bytes32' }],
        ),
    },
    primaryType: kind,
    domain: { chainId: 1, verifyingContract: USDC },
    message: {
      from: FIRST,
      to: ALICE,
      value: '12500000',
      validAfter: 0,
      validBefore: Math.floor(Date.UTC(2099, 0, 31, 12) / 1000),
      nonce: `0x${'34'.repeat(32)}`,
      ...change,
    },
  });
  const show = async (data: object) => {
    const answer = await browser.askAs(APP, 'eth_signTypedData_v4', [FIRST, data]);
    const { user } = await openWindow();
    await shows('Pay with a signature?');
    return { user, answer };
  };

  test('looks like the payment that it is', async () => {
    const { user, answer } = await show(pay('TransferWithAuthorization'));
    await sees('12.5 USDC');
    expect(screen.getByRole('region', { name: 'What would change' }).textContent).toContain(
      'You give12.5 USDC',
    );
    expect(screen.getByRole('region', { name: 'To' }).textContent).toContain(ALICE);
    await sees(/^Whoever gets this signature can carry out the payment until 31\/01\/2099/);
    await sees(/It still works like a transaction/);
    expect(main()).not.toContain('Real apps do not ask for this');
    await expectAccessible();
    await press(user, 'Pay');
    await waitFor(() => {
      expect(answer()).toMatchObject({ result: expect.stringMatching(/^0x/) as unknown });
    });
  });

  test('says when it can be carried out, and by whom', async () => {
    const from = Math.floor(Date.UTC(2098, 5, 1, 12) / 1000);
    await show(pay('ReceiveWithAuthorization', { validAfter: from, validBefore: MOST.toString() }));
    await sees(
      /^The recipient can carry out the payment from 01\/06\/2098, \d\d:\d\d, whenever they like\.$/,
    );
  });

  test('says if it is too late for it', async () => {
    await show(pay('TransferWithAuthorization', { validBefore: 1 }));
    await sees(/^Nobody can carry out this payment any more/);
  });
});

describe('a transaction', () => {
  beforeEach(async () => {
    await connect();
    chain().install(ROUTER, { tokens: { [USDC]: 3_000_123_456n } });
  });
  const swap = { from: FIRST, to: ROUTER, data: '0x12345678', value: toHex(ETHER / 4n) };

  test('says what leaves and what arrives before it asks for a yes', async () => {
    const answer = await browser.askAs(APP, 'eth_sendTransaction', [swap]);
    const { user } = await openWindow();
    // Nothing to approve before Kiwi knows what it would do.
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    const changes = within(await screen.findByRole('region', { name: 'What would change' }));
    expect(changes.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'You give0.25 ETH',
      'You getAbout 3,000.1234 USDC',
    ]);
    expect(screen.getByRole('region', { name: 'The contract that does this' })).toBeDefined();
    expect(main()).toMatch(/FeeAbout 0\.\d+ ETH, at most 0\.\d+/);
    expect(main()).toContain('0x12345678');
    await expectAccessible();
    await press(user, 'Approve');
    await waitFor(() => {
      expect(answer()).toMatchObject({ result: expect.stringMatching(/^0x/) as unknown });
    });

    cleanup();
    await browser.open('/activity/1');
    await shows('app.example');
    expect(main()).toContain('Websiteapp.example');
    expect(main()).toContain('Sent along0.25 ETH');
  });

  test('says how much leaves, even if nobody can try it out', async () => {
    chain().answers['eth_simulateV1'] = undefined;
    await browser.askAs(APP, 'eth_sendTransaction', [
      { from: FIRST, to: ALICE, value: toHex(ETHER / 4n) },
    ]);
    await openWindow();
    await shows('Send this?');
    const changes = within(await screen.findByRole('region', { name: 'What would change' }));
    expect(changes.getByRole('listitem').textContent).toBe('You give0.25 ETH');
  });

  test('that gives away everything needs a second look', async () => {
    const wish = { from: FIRST, to: USDC, data: approve(MOST) };
    await browser.askAs(APP, 'eth_sendTransaction', [wish]);
    const { user } = await openWindow();
    await shows('Let somebody spend a token?');
    await sees('All your USDC');
    await sees(/take all your USDC/);
    expect(main()).toContain('Nothing leaves your account, and nothing arrives.');
    await press(user, 'Approve');
    await sees('If you are sure, tick the box first.');
    expect(chain().waiting()).toEqual([]);
    await expectAccessible();
  });

  test('that hands over a whole collection is called that', async () => {
    const abi = [
      {
        type: 'function',
        name: 'setApprovalForAll',
        stateMutability: 'nonpayable',
        inputs: [{ type: 'address' }, { type: 'bool' }],
        outputs: [],
      },
    ] as const;
    const data = encodeFunctionData({ abi, args: [ROUTER, true] });
    chain().answers['eth_simulateV1'] = undefined;
    await browser.askAs(APP, 'eth_sendTransaction', [{ from: FIRST, to: ALICE, data }]);
    await openWindow();
    await shows('Let somebody take a whole collection?');
    await sees('All of 0x3C44Cd…4293BC');
    await sees(/take everything that you have from this collection/);
  });

  test('that sends an NFT shows which one, and never only its name', async () => {
    const abi = parseAbi(['function safeTransferFrom(address from, address to, uint256 id)']);
    const cards = '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512';
    const id = 123_456_789_012_345_678n;
    const data = encodeFunctionData({ abi, args: [FIRST, ALICE, id] });
    chain().addCollection(
      cards,
      { standard: 'erc721', name: 'Kiwi Cards' },
      { [String(id)]: { [FIRST]: 1n } },
    );
    await browser.askAs(APP, 'eth_sendTransaction', [{ from: FIRST, to: cards, data }]);
    const { user } = await openWindow();
    await shows('Send this NFT?');
    const changes = within(await screen.findByRole('region', { name: 'What would change' }));
    expect(changes.getByRole('listitem').textContent).toBe(
      'You giveKiwi Cards #123456…3456780xe7f172…3F0512',
    );
    expect(screen.getByRole('region', { name: 'To' }).textContent).toContain('3C44');
    await expectAccessible();
    await press(user, 'Approve');
    await waitFor(() => {
      expect(chain().waiting()).toHaveLength(1);
    });
    cleanup();
    await browser.open('/activity/1');
    await shows('Sending Kiwi Cards #123456…345678');
    expect(main()).toContain(`Number${String(id)}`);
  });

  test('that sends money along with an NFT is not called a transfer', async () => {
    const abi = parseAbi(['function safeTransferFrom(address from, address to, uint256 id)']);
    const cards = '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512';
    const data = encodeFunctionData({ abi, args: [FIRST, ALICE, 7n] });
    const wish = { from: FIRST, to: cards, data, value: toHex(ETHER / 10n) };
    chain().addCollection(cards, { standard: 'erc721', name: 'Cards' }, { 7: { [FIRST]: 1n } });
    await browser.askAs(APP, 'eth_sendTransaction', [wish]);
    await openWindow();
    const changes = within(await screen.findByRole('region', { name: 'What would change' }));
    expect(changes.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'You give0.1 ETH',
      'You giveCards #70xe7f172…3F0512',
    ]);
    expect(heading()).toBe('Approve this transaction?');
  });

  test('that brings an NFT says that it may be a copy', async () => {
    const topics = [
      '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
      ...[ALICE, FIRST, toHex(1)].map((part) => padHex(part as Hex, { size: 32 })),
    ];
    chain().install(ROUTER, { logs: [{ address: ALICE, topics, data: '0x' }] });
    chain().addCollection(ALICE, { standard: 'erc721', name: 'Bored Apes' });
    await browser.askAs(APP, 'eth_sendTransaction', [swap]);
    await openWindow();
    const changes = within(await screen.findByRole('region', { name: 'What would change' }));
    expect(changes.getAllByRole('listitem').at(-1)?.textContent).toBe(
      'You getBored Apes #10x3C44Cd…4293BC',
    );
    await sees(/cannot tell whether the NFT that arrives is the real one/);
  });

  test('with a limit says how much', async () => {
    const wish = { from: FIRST, to: USDC, data: approve(1_500_000n, ALICE) };
    await browser.askAs(APP, 'eth_sendTransaction', [wish]);
    await openWindow();
    await sees('Up to 1.5 USDC');
    await sees(/There is no app at the address that could take it/);
  });

  test('without any change says that Kiwi does not know what it is for', async () => {
    chain().install(ROUTER, {});
    const answer = await browser.askAs(APP, 'eth_sendTransaction', [{ ...swap, value: '0x0' }]);
    const { user } = await openWindow();
    await sees('Nothing leaves your account, and nothing arrives.');
    await sees(/Kiwi cannot tell what this is for/);
    await expectAccessible();
    // It is only said. Nobody has to tick a box for that.
    await press(user, 'Approve');
    await waitFor(() => {
      expect(answer()).toMatchObject({ result: expect.stringMatching(/^0x/) as unknown });
    });
  });

  test('that would fail can only be rejected', async () => {
    chain().install(ROUTER, { fails: true });
    await browser.askAs(APP, 'eth_sendTransaction', [swap]);
    const { user } = await openWindow();
    await sees('This would fail, so Kiwi did not prepare it.');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    chain().install(ROUTER, {});
    await user.click(button('Try again'));
    await screen.findByRole('button', { name: 'Approve' });
  });

  test('that is out of date is looked at again before it is sent', async () => {
    const answer = await browser.askAs(APP, 'eth_sendTransaction', [swap]);
    const { user } = await openWindow();
    await screen.findByRole('button', { name: 'Approve' });
    await ready('Approve');
    browser.clock.now += 6 * 60_000;
    await user.click(button('Approve'));
    await sees(/This was out of date, so Kiwi looked again/);
    expect(chain().waiting()).toEqual([]);
    await press(user, 'Approve');
    await waitFor(() => {
      expect(answer()).toMatchObject({ result: expect.stringMatching(/^0x/) as unknown });
    });
  });
});

describe('networks', () => {
  beforeEach(() => connect());

  test('are changed for the website only, and the window says so', async () => {
    await browser.askAs(APP, 'wallet_switchEthereumChain', [{ chainId: '0xaa36a7' }]);
    const { user } = await openWindow();
    await shows('Use Sepolia on this website?');
    expect(main()).toContain('Kiwi itself stays where it is');
    expect(main()).toContain('AccountAccount 1NetworkEthereum');
    expect(main()).toContain('From now onSepolia, where money is worth nothing');
    await expectAccessible();
    await press(user, 'Switch');
    await waitFor(() => {
      expect(browser.closed).toHaveBeenCalled();
    });
  });

  test('that a website brings along show who chose their names', async () => {
    const server = 'https://chain.example/rpc?key=secret';
    const network = {
      chainId: '0x7a69',
      chainName: 'My chain',
      nativeCurrency: { symbol: 'PLAY', decimals: 18 },
      rpcUrls: [server],
    };
    await browser.askAs(APP, 'wallet_addEthereumChain', [network]);
    const { user } = await openWindow();
    await shows('Add a network?');
    await sees(/The website has chosen all of this/);
    expect(main()).toContain('Chain ID31337');
    expect(main()).toContain('Serverchain.example');
    expect(main()).not.toContain('secret');
    await expectAccessible();
    // The server does not answer.
    await press(user, 'Add and use it');
    await sees(/does not answer Kiwi/);
    browser.internet.add(server, 31337);
    await press(user, 'Add and use it');
    await waitFor(() => {
      expect(browser.closed).toHaveBeenCalled();
    });
  });
});

describe('the popup', () => {
  test('says what the website behind it sees, and can show it another account', async () => {
    await connect();
    await browser.service.addAccount({});
    const { user } = await browser.open('/', 'popup');
    const section = within(await screen.findByRole('region', { name: 'This website' }));
    expect(section.getByText('app.example')).toBeDefined();
    expect(section.getByText('Sees Account 1, on Ethereum')).toBeDefined();
    await user.click(section.getByRole('button', { name: 'Show it Account 2 instead' }));
    await sees('Sees Account 2, on Ethereum');
    expect(screen.queryByRole('button', { name: /instead/ })).toBeNull();
    await expectAccessible();
  });

  test('says nothing about a website that has never asked', async () => {
    await browser.open('/', 'popup');
    await sees('None of the tokens in your list.');
    await act(() => browser.finish());
    expect(screen.queryByRole('region', { name: 'This website' })).toBeNull();
  });

  test('brings back a request that nobody has seen', async () => {
    await browser.askAs(APP, 'eth_requestAccounts');
    const { shown } = browser.windows.notes;
    const { user } = await browser.open('/', 'popup');
    expect(main()).toContain('app.example is waiting for your answer.');
    await user.click(button('See what it wants'));
    await waitFor(() => {
      expect(browser.closed).toHaveBeenCalled();
    });
    expect(browser.windows.notes.shown).toBe(shown + 1);
  });
});

describe('the list of connected websites', () => {
  test('lets the user change and end every connection', async () => {
    await browser.service.addAccount({});
    await connect(APP, FIRST);
    await connect(OTHER, SECOND);
    const { user } = await browser.open('/settings');
    await user.click(link('Connected websites'));
    await shows('Connected websites');
    const account = await screen.findByLabelText<HTMLSelectElement>('Account for app.example');
    expect(account.selectedOptions[0]?.textContent).toBe('Account 1');
    await expectAccessible();
    await user.selectOptions(account, 'Account 2');
    await waitFor(async () => {
      expect(await browser.service.getSites({})).toMatchObject([
        { account: SECOND },
        { account: SECOND },
      ]);
    });
    await user.click(button('Disconnect app.example'));
    await waitFor(() => {
      expect(screen.queryByText('app.example')).toBeNull();
    });
    expect(screen.getByText('other.example')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Disconnect all' })).toBeNull();
    await user.click(button('Disconnect other.example'));
    await sees(/None\. To connect one/);
  });

  test('can be emptied at once', async () => {
    await connect(APP);
    await connect(OTHER);
    const { user } = await browser.open('/sites');
    await user.click(await screen.findByRole('button', { name: 'Disconnect all' }));
    await sees(/None\. To connect one/);
    expect(heading()).toBe('Connected websites');
  });
});
