import { act, cleanup, configure, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { App } from '../src/App.tsx';
import type { Provider } from '../src/kiwi.ts';

// A busy computer needs more than the usual second.
configure({ asyncUtilTimeout: 5_000 });

const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const ALICE = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const HASH = `0x${'ab'.repeat(32)}`;
const word = (amount: bigint) => amount.toString(16).padStart(64, '0');

type Listener = (value: unknown) => void;

/** Kiwi as a website sees it. `answers` says what each method gives, and a test can change that at any time. */
function fakeKiwi(accounts: string[] = []) {
  const listeners = new Map<string, Set<Listener>>();
  const asked: { method: string; params: readonly unknown[] }[] = [];
  const answers: Record<string, unknown> = {
    eth_accounts: accounts,
    eth_chainId: '0x1',
    eth_getBalance: '0x4b62bb26f43fc210',
    // There is no contract that answers several questions at once, so every token is asked by itself.
    eth_call: '0x',
    eth_getTransactionReceipt: null,
  };
  const provider: Provider = {
    request: async ({ method, params = [] }) => {
      asked.push({ method, params });
      const answer = answers[method];
      const value: unknown =
        typeof answer === 'function' ? await (answer as () => unknown)() : answer;
      if (value instanceof Error) throw value;
      return value;
    },
    on: (event, listener) =>
      listeners.set(event, (listeners.get(event) ?? new Set()).add(listener)),
    removeListener: (event, listener) => listeners.get(event)?.delete(listener),
  };
  const say = (event: string, value: unknown): void => {
    act(() => {
      for (const listener of listeners.get(event) ?? []) listener(value);
    });
  };
  /** Answers a question for wallets, as in EIP-6963. */
  const introduce = (rdns = 'app.vercel.kiwiwallet') => {
    const detail = { info: { rdns, name: 'Kiwi Wallet' }, provider };
    const announce = () =>
      window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
    window.addEventListener('eip6963:requestProvider', announce);
    cleanups.push(() => {
      window.removeEventListener('eip6963:requestProvider', announce);
    });
  };
  const of = (method: string) => asked.filter((one) => one.method === method);
  return { answers, asked, of, say, introduce };
}
const cleanups: (() => void)[] = [];
const refusal = (code: number, message = '') => Object.assign(new Error(message), { code });

afterEach(() => {
  cleanup();
  for (const undo of cleanups.splice(0)) undo();
  vi.useRealTimers();
});

const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const shows = (title: string) =>
  waitFor(() => {
    expect(heading()).toBe(title);
  });
async function expectAccessible() {
  // This simulated browser cannot measure colours. packages/ui/test/contrast.test.ts does.
  const { violations } = await axe.run(document.body, {
    rules: { 'color-contrast': { enabled: false } },
  });
  expect(violations.map(({ id, nodes }) => [id, nodes[0]?.html])).toEqual([]);
}
/** Opens the site for somebody who has connected it before. */
async function openConnected(change: Record<string, unknown> = {}) {
  const kiwi = fakeKiwi([ME]);
  Object.assign(kiwi.answers, change);
  kiwi.introduce();
  render(<App />);
  await shows('Your account');
  await screen.findByText('5.4321');
  return { kiwi, user: userEvent.setup() };
}

describe('without the extension', () => {
  test('sends people to it, and says that it never asks for secrets', async () => {
    const { container } = render(<App />);
    expect(heading()).toBe('Your keys belong in the extension');
    expect(screen.getByRole('note').textContent).toContain('never asks for a recovery phrase');
    expect(container.querySelectorAll('button, input, select, textarea, form')).toHaveLength(0);
    await expectAccessible();
  });

  test('does not take another wallet for Kiwi', () => {
    const other = fakeKiwi([ME]);
    other.introduce('io.metamask');
    render(<App />);
    expect(heading()).toBe('Your keys belong in the extension');
    expect(other.asked).toEqual([]);
  });
});

describe('connecting', () => {
  test('asks nothing before somebody presses the button, and then shows the account', async () => {
    const kiwi = fakeKiwi();
    kiwi.introduce();
    kiwi.answers['eth_requestAccounts'] = () => {
      kiwi.say('accountsChanged', [ME]);
      return [ME];
    };
    render(<App />);
    await shows('Connect Kiwi');
    expect(kiwi.asked.map(({ method }) => method).sort()).toEqual(['eth_accounts', 'eth_chainId']);
    await expectAccessible();
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await shows('Your account');
    expect(kiwi.of('eth_requestAccounts')).toHaveLength(1);
  });

  test.each([
    [refusal(4001, 'The user said no.'), 'You said no in Kiwi.'],
    [refusal(-32002), 'Kiwi is already asking you something. Look for its window.'],
    [refusal(4900, 'Kiwi does not answer.'), 'Kiwi does not answer.'],
    [refusal(1), 'Something went wrong.'],
  ])('explains why it did not work: %s', async (error, text) => {
    const kiwi = fakeKiwi();
    kiwi.introduce();
    kiwi.answers['eth_requestAccounts'] = error;
    render(<App />);
    await shows('Connect Kiwi');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect((await screen.findByRole('alert')).textContent).toBe(text);
  });
});

describe('the account', () => {
  const call = (to: string, amount: bigint) => {
    const usdc = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
    return to.toLowerCase() === usdc.toLowerCase() ? `0x${word(amount)}` : `0x${word(0n)}`;
  };

  test('shows what is in it, and nothing that is not', async () => {
    const kiwi = fakeKiwi([ME]);
    kiwi.introduce();
    kiwi.answers['eth_call'] = () => {
      const [{ to } = { to: '' }] = (kiwi.asked.at(-1)?.params ?? []) as { to: string }[];
      return to.toLowerCase() === '0xca11bde05977b3631167028862be2a173976ca11'
        ? '0x'
        : call(to, 1_234_567_890n);
    };
    render(<App />);
    const list = within(await screen.findByRole('region', { name: 'On Ethereum' }));
    await list.findByText('5.4321');
    expect(list.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'ETH Ethereum5.4321',
      'USDC USD Coin1,234.5678',
    ]);
    await expectAccessible();
  });

  test('does not hide a token whose balance nobody could read', async () => {
    await openConnected({ eth_call: '0x' });
    const list = within(screen.getByRole('region', { name: 'On Ethereum' }));
    const items = list.getAllByRole('listitem').map((item) => item.textContent);
    expect(items).toContain('USDC USD CoinUnknown');
    // Nobody could check an amount of it either.
    const choices = within(screen.getByLabelText('What')).getAllByRole('option');
    expect(choices.map((choice) => choice.textContent)).toEqual(['ETH']);
  });

  test('changes with the choice that the user makes in Kiwi', async () => {
    const { kiwi } = await openConnected();
    kiwi.say('accountsChanged', [ALICE]);
    await waitFor(() => {
      expect(kiwi.of('eth_getBalance').at(-1)?.params).toEqual([ALICE, 'latest']);
    });
    kiwi.say('accountsChanged', []);
    await shows('Connect Kiwi');
    expect(document.body.textContent).not.toContain('5.4321');
  });

  test('can use another network, if Kiwi agrees', async () => {
    const { kiwi, user } = await openConnected({ wallet_switchEthereumChain: refusal(4001) });
    const network = screen.getByLabelText<HTMLSelectElement>('Network');
    await user.selectOptions(network, 'Polygon');
    expect(kiwi.of('wallet_switchEthereumChain')[0]?.params).toEqual([{ chainId: '0x89' }]);
    expect((await screen.findByRole('alert')).textContent).toBe('You said no in Kiwi.');
    expect(network.value).toBe('1');

    kiwi.say('chainChanged', '0x89');
    await screen.findByRole('region', { name: 'On Polygon' });
    kiwi.say('chainChanged', '0x7a69');
    expect(screen.getByRole('main').textContent).toContain('does not know the network');
    expect(screen.getByLabelText<HTMLSelectElement>('Network').value).toBe('31337');
  });

  test('can be disconnected here as well', async () => {
    const { kiwi, user } = await openConnected({ wallet_revokePermissions: null });
    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(kiwi.of('wallet_revokePermissions')[0]?.params).toEqual([{ eth_accounts: {} }]);
  });

  test('says so if no server answers', async () => {
    const kiwi = fakeKiwi([ME]);
    kiwi.answers['eth_getBalance'] = refusal(-32603);
    kiwi.introduce();
    render(<App />);
    expect(await screen.findByText(/No server of this network answers Kiwi/)).toBeDefined();
  });
});

describe('sending', () => {
  const fill = async (user: ReturnType<typeof userEvent.setup>, to: string, amount: string) => {
    await user.type(screen.getByLabelText('To'), to);
    await user.type(screen.getByLabelText('Amount'), amount);
    await user.click(screen.getByRole('button', { name: 'Continue in Kiwi' }));
  };

  test('only asks Kiwi, and then says what became of it', async () => {
    const { kiwi, user } = await openConnected({ eth_sendTransaction: HASH });
    await fill(user, ALICE, '1.5');
    const sent = within(await screen.findByRole('region', { name: 'Sent from here' }));
    expect(kiwi.of('eth_sendTransaction')[0]?.params).toEqual([
      { from: ME, to: ALICE, value: '0x14d1120d7b160000', data: '0x' },
    ]);
    expect(sent.getByText('1.5 ETH to 0x709979…dc79C8')).toBeDefined();
    expect(sent.getByRole('status').textContent).toBe('Waiting');
    await expectAccessible();
    kiwi.answers['eth_getTransactionReceipt'] = { status: '0x1' };
    await waitFor(
      () => {
        expect(sent.getByRole('status').textContent).toBe('Confirmed');
      },
      { timeout: 6_000 },
    );
  }, 15_000);

  test.each([
    ['half an address', ALICE.slice(0, 20), '1', /This is not an address/],
    ['a typing mistake', ALICE.replace('C5', 'c5'), '1', /typing mistake in this address/],
    ['no amount', ALICE, ' ', /Type an amount/],
    ['too many digits', ALICE, '0.1234567890123456789', /at most 18 digits/],
  ])('with %s does not even ask', async (_, to, amount, text) => {
    const { kiwi, user } = await openConnected();
    await fill(user, to, amount);
    expect((await screen.findByRole('alert')).textContent).toMatch(text);
    expect(kiwi.of('eth_sendTransaction')).toEqual([]);
  });

  test('is not repeated while Kiwi is still asking', async () => {
    const { kiwi, user } = await openConnected({
      eth_sendTransaction: () => new Promise(() => undefined),
    });
    await fill(user, ALICE, '1');
    await user.click(await screen.findByRole('button', { name: 'Look at the window of Kiwi…' }));
    expect(kiwi.of('eth_sendTransaction')).toHaveLength(1);
  });
});
