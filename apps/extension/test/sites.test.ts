// @vitest-environment node
import {
  encodeFunctionData,
  erc20Abi,
  type Hex,
  padHex,
  parseAbi,
  parseTransaction,
  recoverMessageAddress,
  recoverTransactionAddress,
  recoverTypedDataAddress,
  toHex,
} from 'viem';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { CODES } from '../src/page/wire.ts';
import { type Kiwi, ME, openKiwi, PASSWORD, SECOND, type Visit } from './open-sites.ts';

vi.mock('../../../packages/wallet-core/src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (await import('./fast-key.ts')).fastKey,
}));

const APP = 'https://app.example';
const ROUTER = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const ALICE = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const ETHER = 10n ** 18n;
const MINUTE = 60_000;
const MOST = 2n ** 256n - 1n;
const POLYGON = 137;

let kiwi: Kiwi;
let site: Visit;

beforeEach(async () => {
  kiwi = await openKiwi();
  site = kiwi.visit(APP);
});

const waiting = () => kiwi.tell('getSiteRequest', {});
/** Says yes to what is waiting. */
const accept = async (choice = '') => {
  const request = await waiting();
  await kiwi.tell('acceptSiteRequest', { id: request?.id ?? '', choice });
  await kiwi.rest();
};
const reject = async (isIgnored = false) => {
  await kiwi.tell('rejectSiteRequest', { id: (await waiting())?.id ?? '', isIgnored });
  await kiwi.rest();
};
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );
const refusal = (code: number) => ({ error: expect.objectContaining({ code }) as unknown });
const approve = (amount: bigint, spender = ROUTER) =>
  encodeFunctionData({
    abi: erc20Abi,
    functionName: 'approve',
    args: [spender as Hex, amount],
  });

describe('who may ask', () => {
  const message = {
    from: 'site',
    kind: 'ask',
    id: crypto.randomUUID(),
    method: 'eth_chainId',
    params: [],
    isInUse: true,
  } as const;

  test.each<[string, object]>([
    ['a page of Kiwi', { origin: 'chrome-extension://kiwi' }],
    ['another extension', { id: 'other', origin: 'chrome-extension://other' }],
    ['a script of another extension in this very page', { id: 'other' }],
    ['something inside a page', { frameId: 4 }],
    ['a page without encryption', { origin: 'http://app.example' }],
    ['a page without an origin', { origin: 'null' }],
    ['a file', { origin: 'file://' }],
    ['nobody in particular', { origin: undefined }],
    ['a sender without a tab', { tab: undefined }],
    ['a sender without a document', { documentId: undefined }],
  ])('%s is ignored', async (_, change) => {
    expect(await site.say(message, { ...site.sender, ...change })).toBe('ignored');
  });

  test.each<[string, unknown]>([
    ['nothing', undefined],
    ['a text', 'eth_accounts'],
    ['a request of a page', { name: 'getState', fields: {} }],
    ['no ID', { ...message, id: undefined }],
    ['a short ID', { ...message, id: '1' }],
    ['no method', { ...message, method: 5 }],
    ['an unknown kind', { ...message, kind: 'order' }],
    ['no word about the user', { ...message, isInUse: 'yes' }],
    ['far too much', { ...message, params: ['x'.repeat(700_000)] }],
  ])('a message with %s is ignored', async (_, broken) => {
    expect(await site.say(broken as typeof message)).toBe('ignored');
  });

  test('this computer counts as safe, and every port is a website of its own', async () => {
    const local = kiwi.visit('http://localhost:3000');
    expect(await kiwi.connect(local)).toEqual({ result: [ME] });
    for (const origin of ['http://localhost:3001', 'http://127.0.0.1:3000', 'https://localhost']) {
      expect(await kiwi.visit(origin).get('eth_accounts')).toEqual({ result: [] });
    }
  });
});

describe('a website that nobody has connected', () => {
  test('sees no account, and always the same network', async () => {
    await kiwi.tell('selectNetwork', { chainId: POLYGON });
    expect(await site.get('eth_accounts')).toEqual({ result: [] });
    expect(await site.get('eth_chainId')).toEqual({ result: '0x1' });
    expect(await site.get('net_version')).toEqual({ result: '1' });
    expect(await site.get('wallet_getPermissions')).toEqual({ result: [] });
    expect(kiwi.windows.notes.shown).toBe(0);
  });

  test.each([
    ['personal_sign', ['0x00', ME]],
    ['eth_signTypedData_v4', [ME, '{}']],
    ['eth_sendTransaction', [{ from: ME, to: ALICE }]],
    ['wallet_switchEthereumChain', [{ chainId: '0x89' }]],
    ['wallet_addEthereumChain', [{ chainId: '0x7a69' }]],
    ['wallet_revokePermissions', [{ eth_accounts: {} }]],
    ['eth_getBalance', [ME, 'latest']],
    ['eth_call', [{}]],
  ])('cannot use %s, and no window opens for it', async (method, params) => {
    kiwi.internet.asked.length = 0;
    expect(await site.get(method, params)).toEqual(refusal(CODES.unauthorized));
    expect(kiwi.windows.notes.shown).toBe(0);
    expect(kiwi.internet.asked).toEqual([]);
  });

  test.each([
    'eth_sign',
    'eth_signTransaction',
    'eth_signTypedData',
    'eth_signTypedData_v3',
    'eth_sendRawTransaction',
    'wallet_sendCalls',
    'wallet_watchAsset',
    'eth_getEncryptionPublicKey',
    'getState',
    'revealPhrase',
    'constructor',
    '__proto__',
    '',
  ])('gets no further with %s, even when it is connected', async (method) => {
    expect(await site.get(method, [ME])).toEqual(refusal(CODES.unsupported));
    await kiwi.connect(site);
    expect(await site.get(method, [ME])).toEqual(refusal(CODES.unsupported));
  });

  test('hears why eth_sign is refused', async () => {
    const message = expect.stringContaining('hide a transaction') as unknown;
    expect(await site.get('eth_sign', [ME, '0x00'])).toMatchObject({ error: { message } });
  });
});

describe('connecting', () => {
  test('shows the website that the browser reports, and gives it the account that the user chose', async () => {
    await kiwi.tell('addAccount', {});
    const { id, reply } = await site.ask('eth_requestAccounts', [
      { origin: 'https://bank.example' },
    ]);
    expect(reply).toEqual({ isWaiting: true });
    expect(kiwi.windows.notes).toMatchObject({ shown: 1, waiting: 1 });
    expect(await waiting()).toEqual({
      id,
      asker: { kind: 'site', origin: APP },
      account: SECOND,
      network: { chainId: 1, name: 'Ethereum' },
      cautions: [],
      wish: { kind: 'connect', cautions: [] },
      more: 0,
      isInsistent: false,
    });

    await accept(ME);
    expect(site.answerTo(id)).toEqual({ result: [ME] });
    expect(site.last('accountsChanged')).toEqual([ME]);
    expect(kiwi.windows.notes.waiting).toBe(0);
    expect(await waiting()).toBeNull();
    // Nothing is kept longer than it is needed.
    expect(kiwi.memory.requests).toEqual([]);
    // From now on without a question.
    expect(await site.get('eth_requestAccounts')).toEqual({ result: [ME] });
    expect(await site.get('eth_accounts')).toEqual({ result: [ME] });
  });

  test('tells nobody else', async () => {
    const other = kiwi.visit('https://other.example');
    await other.get('eth_accounts');
    await kiwi.connect(site);
    expect(await other.get('eth_accounts')).toEqual({ result: [] });
    expect(other.last('accountsChanged')).toEqual([]);
    const lookalikes = ['https://app.example:8443', 'https://sub.app.example', 'https://example'];
    for (const origin of lookalikes) {
      expect(await kiwi.visit(origin).get('eth_accounts')).toEqual({ result: [] });
    }
  });

  test('counts for every tab with this website', async () => {
    const second = kiwi.visit(APP);
    await second.get('eth_accounts');
    await kiwi.connect(site);
    expect(second.last('accountsChanged')).toEqual([ME]);
  });

  test('starts with the network that the wallet uses', async () => {
    await kiwi.tell('selectNetwork', { chainId: POLYGON });
    await site.get('eth_chainId');
    await kiwi.connect(site);
    expect(site.last('chainChanged')).toBe('0x89');
    expect(await site.get('eth_chainId')).toEqual({ result: '0x89' });
  });

  test('only works with an account of this wallet', async () => {
    await site.ask('eth_requestAccounts');
    const { id = '' } = (await waiting()) ?? {};
    expect(await codeOf(kiwi.tell('acceptSiteRequest', { id, choice: ALICE }))).toBe('bad-request');
    expect(await site.get('eth_accounts')).toEqual({ result: [] });
  });

  test('does not happen if the user says no, or closes the window', async () => {
    const { id } = await site.ask('eth_requestAccounts');
    await reject();
    expect(site.answerTo(id)).toEqual(refusal(CODES.rejected));

    const again = await site.ask('eth_requestAccounts');
    expect(await waiting()).toMatchObject({ isInsistent: true });
    await kiwi.storage.remember('window', 5);
    await kiwi.windowClosed(4);
    expect(site.answerTo(again.id)).toBeUndefined();
    await kiwi.windowClosed(5);
    expect(site.answerTo(again.id)).toEqual(refusal(CODES.rejected));
    expect(await site.get('eth_accounts')).toEqual({ result: [] });
  });

  test('can be refused for an hour, without a window', async () => {
    await site.ask('eth_requestAccounts');
    await reject(true);
    const { shown } = kiwi.windows.notes;
    expect(await site.get('eth_requestAccounts')).toEqual(refusal(CODES.rejected));
    expect(kiwi.windows.notes.shown).toBe(shown);
    // Others are not affected.
    const other = await kiwi.visit('https://other.example').ask('eth_requestAccounts');
    expect(other.reply).toEqual({ isWaiting: true });
    await reject();
    await kiwi.tell('touch', {});
    kiwi.clock.now += 61 * MINUTE;
    expect(await site.get('eth_requestAccounts')).toEqual({ isWaiting: true });
  });

  test('does not open a window for a page that nobody is using', async () => {
    const first = await site.ask('eth_requestAccounts', [], { isInUse: false });
    expect(first.reply).toEqual({ isWaiting: true });
    expect(kiwi.windows.notes).toMatchObject({ shown: 0, waiting: 1 });
    expect(await kiwi.tell('getState', {})).toMatchObject({
      waiting: { kind: 'site', origin: APP },
    });
    // Nor does it get into a window that is open for another reason.
    expect(await waiting()).toBeNull();

    // Somebody has clicked in the page. Both wait for the same decision now.
    const second = await site.ask('eth_requestAccounts');
    expect(kiwi.windows.notes).toMatchObject({ shown: 1, waiting: 1 });
    await accept(ME);
    for (const { id } of [first, second]) expect(site.answerTo(id)).toEqual({ result: [ME] });
  });

  test('never slips in between when the user connects another website', async () => {
    const quiet = await kiwi.visit('https://quiet.example').ask('eth_requestAccounts', [], {
      isInUse: false,
    });
    expect(quiet.reply).toEqual({ isWaiting: true });
    await site.ask('eth_requestAccounts');
    expect(await waiting()).toMatchObject({ asker: { origin: APP }, more: 0 });
    await accept(ME);
    expect(await waiting()).toBeNull();
    expect(kiwi.windows.notes.waiting).toBe(1);
    // Closing the window says nothing about somebody who was not in it.
    await kiwi.storage.remember('window', 5);
    await kiwi.windowClosed(5);
    expect(kiwi.windows.notes.waiting).toBe(1);
    // It is there as soon as the user asks for it.
    await kiwi.tell('showSiteRequest', {});
    expect(await waiting()).toMatchObject({ asker: { origin: 'https://quiet.example' } });
  });

  test('comes up when the user returns to a page that was waiting quietly', async () => {
    const { id } = await site.ask('eth_requestAccounts', [], { isInUse: false });
    const remind = (isInUse: boolean) => site.say({ from: 'site', kind: 'remind', id, isInUse });
    expect(await remind(false)).toEqual({ isWaiting: true });
    expect(kiwi.windows.notes.shown).toBe(0);
    expect(await remind(true)).toEqual({ isWaiting: true });
    expect(kiwi.windows.notes.shown).toBe(1);
    expect(await waiting()).toMatchObject({ id });
    // Once is enough.
    await remind(true);
    expect(kiwi.windows.notes.shown).toBe(1);
  });

  test('cannot open the window any more after the third no, for a while', async () => {
    for (let time = 0; time < 3; time++) {
      await site.ask('eth_requestAccounts');
      await reject();
    }
    expect(kiwi.windows.notes.shown).toBe(3);
    const { id, reply } = await site.ask('eth_requestAccounts');
    expect(reply).toEqual({ isWaiting: true });
    expect(kiwi.windows.notes).toMatchObject({ shown: 3, waiting: 1 });
    // Not even by pretending that the user has come back to the page.
    await site.say({ from: 'site', kind: 'remind', id, isInUse: true });
    expect(kiwi.windows.notes.shown).toBe(3);
    expect(await site.get('personal_sign', ['0x00', ME])).toEqual(refusal(CODES.unauthorized));
    // The user can still find it, and say no once more.
    await kiwi.tell('showSiteRequest', {});
    await reject();
    expect(site.answerTo(id)).toEqual(refusal(CODES.rejected));
    kiwi.clock.now += 11 * MINUTE;
    await site.ask('eth_requestAccounts');
    expect(kiwi.windows.notes.shown).toBe(5);
  });

  test('is asked for once per website, and by not too many at a time', async () => {
    await site.ask('eth_requestAccounts');
    expect(await kiwi.visit(APP).get('eth_requestAccounts')).toEqual(refusal(CODES.busy));
    for (let count = 1; count < 20; count++) {
      const { reply } = await kiwi
        .visit(`https://${String(count)}.example`)
        .ask('eth_requestAccounts');
      expect(reply).toEqual({ isWaiting: true });
    }
    expect(await waiting()).toMatchObject({ asker: { origin: APP }, more: 19 });
    const last = kiwi.visit('https://last.example');
    expect(await last.get('eth_requestAccounts')).toEqual(refusal(CODES.limit));
  });

  test('is not refused by a window that is closing, because everything in it was decided', async () => {
    await site.ask('eth_requestAccounts');
    await kiwi.storage.remember('window', 5);
    await accept(ME);
    expect(await waiting()).toBeNull();
    const other = await kiwi.visit('https://other.example').ask('eth_requestAccounts');
    await kiwi.windowClosed(5);
    expect(await waiting()).toMatchObject({ id: other.id });
  });

  test('keeps the window open until the website has its answer', async () => {
    // Without the window, nobody might be left who starts Kiwi again if the browser stops it now.
    const { id } = await site.ask('eth_requestAccounts');
    const arrivals: (() => void)[] = [];
    const push = vi.spyOn(kiwi.windows, 'push').mockImplementation((_, message) => {
      if (!('id' in message)) return Promise.resolve(true);
      return new Promise((resolve) =>
        arrivals.push(() => {
          resolve(true);
        }),
      );
    });
    const settled = { accept: false, window: false };
    void kiwi.tell('acceptSiteRequest', { id, choice: ME }).then(() => {
      settled.accept = true;
    });
    await kiwi.rest();
    const next = waiting().finally(() => {
      settled.window = true;
    });
    await kiwi.rest();
    expect(settled).toEqual({ accept: false, window: false });
    // Another website that asks in the meantime gets this window, and not a second one.
    await kiwi.storage.remember('window', 5);
    push.mockRestore();
    const other = await kiwi.visit('https://other.example').ask('eth_requestAccounts');
    for (const arrive of arrivals) arrive();
    expect(await next).toMatchObject({ id: other.id });
    expect(settled.accept).toBe(true);
    expect(await kiwi.storage.recall('window')).toBe(5);
  });

  test('is forgotten if the page goes away', async () => {
    await site.ask('eth_requestAccounts');
    await site.leave();
    expect(await waiting()).toBeNull();
    expect(kiwi.windows.notes.waiting).toBe(0);
  });

  test('with permissions, as in EIP-2255, always lets the user choose again', async () => {
    await kiwi.tell('addAccount', {});
    await kiwi.connect(site);
    const { id, reply } = await site.ask('wallet_requestPermissions', [{ eth_accounts: {} }]);
    expect(reply).toEqual({ isWaiting: true });
    await accept(SECOND);
    const granted = {
      result: [
        {
          invoker: APP,
          parentCapability: 'eth_accounts',
          caveats: [{ type: 'restrictReturnedAccounts', value: [SECOND] }],
          date: kiwi.clock.now,
        },
      ],
    };
    expect(site.answerTo(id)).toEqual(granted);
    expect(await site.get('wallet_getPermissions')).toEqual(granted);
    for (const params of [[], [{}], [{ eth_accounts: {}, snap: {} }], [{ files: {} }]]) {
      const answer = await site.get('wallet_requestPermissions', params);
      expect(answer).toEqual(refusal(CODES.invalidParams));
    }
  });

  test('warns about names that can imitate others', async () => {
    await kiwi.visit('https://xn--pple-43d.example').ask('eth_requestAccounts');
    expect(await waiting()).toMatchObject({
      asker: { origin: 'https://xn--pple-43d.example' },
      wish: { cautions: [{ kind: 'foreign-letters', isDangerous: false }] },
    });
  });
});

describe('changing one’s mind', () => {
  beforeEach(async () => {
    await kiwi.tell('addAccount', {});
    await kiwi.connect(site);
  });

  test('the user can show a website another account', async () => {
    await kiwi.tell('setSiteAccount', { origin: APP, address: SECOND });
    await kiwi.rest();
    expect(site.last('accountsChanged')).toEqual([SECOND]);
    expect(await kiwi.tell('getSites', {})).toMatchObject([{ origin: APP, account: SECOND }]);
    // The account in use is something else.
    await kiwi.tell('selectAccount', { address: ME });
    expect(await site.get('eth_accounts')).toEqual({ result: [SECOND] });
    const wrong = { origin: APP, address: ALICE };
    expect(await codeOf(kiwi.tell('setSiteAccount', wrong))).toBe('bad-request');
  });

  test('which also ends what was waiting for the first one', async () => {
    const { id } = await site.ask('personal_sign', ['Hello', ME]);
    await kiwi.tell('setSiteAccount', { origin: APP, address: SECOND });
    await kiwi.rest();
    expect(site.answerTo(id)).toEqual(refusal(CODES.unauthorized));
    expect(await waiting()).toBeNull();
  });

  test('and disconnect it, which also ends what it was waiting for', async () => {
    const { id } = await site.ask('personal_sign', ['Hello', ME]);
    await kiwi.tell('disconnectSite', { origin: APP });
    await kiwi.rest();
    expect(site.answerTo(id)).toEqual(refusal(CODES.unauthorized));
    expect(site.last('accountsChanged')).toEqual([]);
    expect(await waiting()).toBeNull();
    expect(await kiwi.tell('getSites', {})).toEqual([]);
  });

  test('or all of them', async () => {
    await kiwi.connect(kiwi.visit('https://other.example'));
    expect(await kiwi.tell('getSites', {})).toHaveLength(2);
    await kiwi.tell('disconnectAllSites', {});
    expect(await kiwi.tell('getSites', {})).toEqual([]);
  });

  test('a website can give its permission back', async () => {
    expect(await site.get('wallet_revokePermissions', [{ eth_accounts: {} }])).toEqual({
      result: null,
    });
    expect(await site.get('eth_accounts')).toEqual({ result: [] });
  });

  test('the popup knows what the website behind it sees', async () => {
    expect(await kiwi.tell('getSiteInTab', { tab: site.tab })).toMatchObject({
      origin: APP,
      site: { account: ME, network: 'Ethereum' },
    });
    const other = kiwi.visit('https://other.example');
    expect(await kiwi.tell('getSiteInTab', { tab: other.tab })).toBeNull();
    await other.get('eth_accounts');
    expect(await kiwi.tell('getSiteInTab', { tab: other.tab })).toEqual({
      origin: 'https://other.example',
      site: null,
    });
    // By now, there may be another website in the same tab, which has not asked for anything.
    kiwi.windows.notes.gone.add(site.document);
    expect(await kiwi.tell('getSiteInTab', { tab: site.tab })).toBeNull();
  });
});

describe('while the wallet is locked', () => {
  beforeEach(async () => {
    await kiwi.tell('selectNetwork', { chainId: POLYGON });
    await kiwi.connect(site);
    await kiwi.tell('lock', {});
    await kiwi.rest();
  });

  test('a website sees no account, but its network does not change', async () => {
    expect(site.last('accountsChanged')).toEqual([]);
    expect(site.last('chainChanged')).toBe('0x89');
    expect(await site.get('eth_accounts')).toEqual({ result: [] });
    expect(await site.get('eth_chainId')).toEqual({ result: '0x89' });
    expect(await site.get('personal_sign', ['Hello', ME])).toEqual(refusal(CODES.unauthorized));
    // Nobody can tell from outside that this one is connected.
    const again = kiwi.visit(APP);
    expect(await again.get('eth_chainId')).toEqual({ result: '0x1' });
  });

  test('it gets its account back without a question, once the wallet is open', async () => {
    const { id, reply } = await site.ask('eth_requestAccounts');
    expect(reply).toEqual({ isWaiting: true });
    const waitingSite = { kind: 'site', origin: APP };
    expect(await kiwi.tell('getState', {})).toEqual({
      status: 'locked',
      waiting: waitingSite,
      canLink: false,
    });
    expect(await codeOf(waiting())).toBe('locked');
    await kiwi.tell('unlock', { password: PASSWORD });
    await kiwi.rest();
    expect(site.answerTo(id)).toEqual({ result: [ME] });
    expect(site.last('accountsChanged')).toEqual([ME]);
    expect(await waiting()).toBeNull();
  });

  test('a new website has to wait for the user', async () => {
    const other = kiwi.visit('https://other.example');
    const { id } = await other.ask('eth_requestAccounts');
    await kiwi.tell('unlock', { password: PASSWORD });
    await kiwi.rest();
    expect(other.answerTo(id)).toBeUndefined();
    expect(await waiting()).toMatchObject({ asker: { origin: 'https://other.example' } });
  });

  test('it hears nothing at all if there is no wallet any more', async () => {
    await kiwi.tell('eraseWallet', {});
    await kiwi.rest();
    expect(await site.get('eth_accounts')).toEqual({ result: [] });
    const { reply } = await site.ask('eth_requestAccounts');
    expect(reply).toEqual({ isWaiting: true });
    expect(await kiwi.tell('getState', {})).toEqual({
      status: 'empty',
      waiting: { kind: 'site', origin: APP },
      canLink: false,
    });
  });
});

describe('a message', () => {
  const sign = async (...params: unknown[]) => {
    const { id } = await site.ask('personal_sign', params);
    const request = await waiting();
    await accept();
    const answer = site.answerTo(id);
    return { wish: request?.wish, signature: (answer as { result: Hex }).result };
  };
  beforeEach(() => kiwi.connect(site));

  test('is shown as it is, and signed as it is', async () => {
    const message = 'Hello Kiwi 🥝, this is\nyours: ü';
    const { wish, signature } = await sign(toHex(message), ME);
    expect(wish).toEqual({ kind: 'message', text: message, bytes: toHex(message), cautions: [] });
    expect(await recoverMessageAddress({ message, signature })).toBe(ME);
  });

  test('can come as text, or in the wrong order', async () => {
    const message = 'just text';
    for (const params of [
      [message, ME],
      [ME.toLowerCase(), message],
      [ME, toHex(message)],
    ]) {
      const { wish, signature } = await sign(...params);
      expect(wish).toMatchObject({ text: message });
      expect(await recoverMessageAddress({ message, signature })).toBe(ME);
    }
  });

  test.each<[string, unknown[], number]>([
    ['another account', ['Hello', SECOND], CODES.unauthorized],
    ['no account', ['Hello'], CODES.unauthorized],
    ['no message', [undefined, ME], CODES.invalidParams],
    ['a number as the message', [5, ME], CODES.invalidParams],
  ])('with %s is refused before anybody sees it', async (_, params, code) => {
    expect(await site.get('personal_sign', params)).toEqual(refusal(code));
    expect(await waiting()).toBeNull();
  });

  test('is not signed if the user says no', async () => {
    const { id } = await site.ask('personal_sign', ['Hello', ME]);
    await reject();
    expect(site.answerTo(id)).toEqual(refusal(CODES.rejected));
  });

  test('has to be short enough to be read', async () => {
    const long = 'x'.repeat(200_000);
    expect(await site.get('personal_sign', [long, ME])).toEqual(refusal(CODES.invalidParams));
    expect(await waiting()).toBeNull();
  });

  test('has to be decided before the website can ask for more', async () => {
    const { id } = await site.ask('personal_sign', ['one', ME]);
    expect(await site.get('personal_sign', ['two', ME])).toEqual(refusal(CODES.busy));
    expect(await waiting()).toMatchObject({ id, wish: { text: 'one' } });
  });
});

describe('typed data', () => {
  const permit = (change: object = {}) => ({
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      Permit: [
        { name: 'owner', type: 'address' },
        { name: 'spender', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'Permit',
    domain: { name: 'USD Coin', chainId: 1, verifyingContract: USDC },
    message: { owner: ME, spender: ROUTER, value: '1500000', nonce: 0, deadline: '9999999999' },
    ...change,
  });
  beforeEach(() => kiwi.connect(site));

  test('is signed exactly as it was shown', async () => {
    const data = permit();
    const extended = { ...data, message: { ...data.message, hidden: 'more' } };
    const { id } = await site.ask('eth_signTypedData_v4', [ME, JSON.stringify(extended)]);
    const { wish } = (await waiting()) ?? {};
    expect(wish).toMatchObject({ kind: 'typed-data', title: 'Permit', purpose: 'permit' });
    expect(JSON.stringify(wish)).not.toContain('hidden');
    await accept();
    const { result: signature } = site.answerTo(id) as { result: Hex };
    const { types, primaryType, domain, message } = data;
    const signed = { types, primaryType, domain, message, signature };
    expect(await recoverTypedDataAddress(signed as never)).toBe(ME);
  });

  test('that lets somebody spend a token says who, and how much', async () => {
    kiwi.internet.chain(1).install(ROUTER, {});
    await site.ask('eth_signTypedData_v4', [ME, permit()]);
    const { id = '' } = (await waiting()) ?? {};
    expect(await kiwi.tell('examineSiteRequest', { id })).toMatchObject({
      id: '',
      transaction: null,
      grants: [
        { spender: ROUTER, address: USDC, limit: { amount: '1.5' }, token: { symbol: 'USDC' } },
      ],
      cautions: [],
    });
  });

  test('that takes a permission back is no permission', async () => {
    const { message } = permit();
    await site.ask('eth_signTypedData_v4', [ME, permit({ message: { ...message, value: 0 } })]);
    const { id = '' } = (await waiting()) ?? {};
    const { grants, cautions } = await kiwi.tell('examineSiteRequest', { id });
    expect({ grants, cautions }).toEqual({ grants: [], cautions: [] });
  });

  test('that lets a person spend everything is as dangerous as it sounds', async () => {
    const { message } = permit();
    const all = permit({ message: { ...message, spender: ALICE, value: MOST.toString() } });
    await site.ask('eth_signTypedData_v4', [ME, all]);
    const { id = '' } = (await waiting()) ?? {};
    const { grants, cautions } = await kiwi.tell('examineSiteRequest', { id });
    expect(grants).toMatchObject([{ limit: null }]);
    expect(cautions).toEqual([
      { kind: 'unlimited', isDangerous: true, symbol: 'USDC' },
      { kind: 'person', isDangerous: true },
    ]);
  });

  describe('that pays somebody', () => {
    const payment = (change: object = {}, primaryType = 'TransferWithAuthorization') => ({
      types: {
        EIP712Domain: permit().types.EIP712Domain,
        [primaryType]: [
          { name: 'from', type: 'address' },
          { name: 'to', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'validAfter', type: 'uint256' },
          { name: 'validBefore', type: 'uint256' },
          { name: 'nonce', type: 'bytes32' },
        ],
      },
      primaryType,
      domain: permit().domain,
      message: {
        from: ME,
        to: ALICE,
        value: '1500000',
        validAfter: 0,
        validBefore: 1_800_000_000,
        nonce: `0x${'12'.repeat(32)}`,
        ...change,
      },
    });
    const examine = async (data: object) => {
      await site.ask('eth_signTypedData_v4', [ME, data]);
      const { id = '', wish } = (await waiting()) ?? {};
      expect(wish).toMatchObject({ kind: 'typed-data', purpose: 'payment', cautions: [] });
      return kiwi.tell('examineSiteRequest', { id });
    };

    test('says who gets how much, and until when', async () => {
      expect(await examine(payment())).toMatchObject({
        id: '',
        transaction: null,
        payment: {
          recipient: ALICE,
          after: null,
          before: 1_800_000_000_000,
          isForRecipient: false,
        },
        changes: [{ isIncoming: false, amount: '1.5', symbol: 'USDC', address: USDC }],
        grants: [],
        cautions: [{ kind: 'first-time' }, { kind: 'unused' }],
      });
    });

    test('says if only the recipient can carry it out', async () => {
      const { payment: found } = await examine(payment({}, 'ReceiveWithAuthorization'));
      expect(found).toMatchObject({ isForRecipient: true });
    });

    test('has no end if nobody will see that day', async () => {
      const always = payment({ validBefore: MOST.toString(), validAfter: 1_700_000_000 });
      const { payment: found } = await examine(always);
      expect(found).toMatchObject({ after: 1_700_000_000_000, before: null });
    });

    test('is dangerous if the token itself would get it, or if it is not about this account', async () => {
      const { cautions } = await examine(payment({ to: USDC, from: SECOND }));
      expect(cautions).toEqual([
        { kind: 'other-account', isDangerous: true },
        { kind: 'token-contract', isDangerous: true },
        { kind: 'contract', isDangerous: false },
      ]);
    });

    test('is as dangerous if it is a token that Kiwi has never seen', async () => {
      const token = { address: ROUTER, symbol: 'NEW', name: 'New', decimals: 0 } as const;
      kiwi.internet.chain(1).addToken(token);
      const data = payment({ to: ROUTER });
      const { changes, cautions } = await examine({
        ...data,
        domain: { ...data.domain, verifyingContract: ROUTER },
      });
      expect(changes).toMatchObject([{ amount: '1500000', symbol: 'NEW' }]);
      expect(cautions.map(({ kind }) => kind)).toEqual(
        expect.arrayContaining(['token-contract', 'unverified']),
      );
    });

    test('for nothing changes nothing', async () => {
      const { changes } = await examine(payment({ value: 0 }));
      expect(changes).toEqual([]);
    });
  });

  test.each<[string, object, number]>([
    ['for another network', { domain: { ...permit().domain, chainId: 5 } }, CODES.invalidParams],
    ['with a missing field', { message: { owner: ME } }, CODES.invalidParams],
    ['without types', { types: {} }, CODES.invalidParams],
  ])('%s is refused before anybody sees it', async (_, change, code) => {
    const answer = await site.get('eth_signTypedData_v4', [ME, permit(change)]);
    expect(answer).toEqual(refusal(code));
    expect(await waiting()).toBeNull();
  });

  test('for another account, or as no JSON, is refused too', async () => {
    const wrong = await site.get('eth_signTypedData_v4', [SECOND, permit()]);
    expect(wrong).toEqual(refusal(CODES.unauthorized));
    const broken = await site.get('eth_signTypedData_v4', [ME, '{"types":']);
    expect(broken).toEqual(refusal(CODES.invalidParams));
  });
});

describe('a transaction', () => {
  const call = { from: ME, to: ROUTER, data: '0x12345678', value: toHex(ETHER) };
  const start = async (wish: object = call) => {
    const { id, reply } = await site.ask('eth_sendTransaction', [wish]);
    expect(reply).toEqual({ isWaiting: true });
    return id;
  };
  const examine = async () => kiwi.tell('examineSiteRequest', { id: (await waiting())?.id ?? '' });
  const activity = () => kiwi.tell('getActivity', {});

  beforeEach(async () => {
    await kiwi.connect(site);
    // An app that takes one ether and gives 3,000 USDC.
    kiwi.internet.chain(1).install(ROUTER, { tokens: { [USDC]: 3_000_000_000n } });
  });

  test('says what would really change, and then does exactly that', async () => {
    const sent: Hex[] = [];
    const { answers } = kiwi.internet.chain(1);
    const send = answers['eth_sendRawTransaction'] as (params: [Hex]) => Promise<Hex>;
    answers['eth_sendRawTransaction'] = (params: [Hex]) => {
      sent.push(...params);
      return send(params);
    };
    const id = await start();
    expect(await waiting()).toMatchObject({ wish: { kind: 'transaction' }, account: ME });
    const review = await examine();
    expect(review).toMatchObject({
      transaction: { kind: 'call', recipient: ROUTER, symbol: 'ETH', data: '0x12345678' },
      changes: [
        { isIncoming: false, amount: '1', symbol: 'ETH', token: null },
        { isIncoming: true, amount: '3000', symbol: 'USDC', address: USDC },
      ],
      items: [],
      grants: [],
      cautions: [],
    });

    await accept(review.id);
    const { result: hash } = site.answerTo(id) as { result: Hex };
    expect(sent).toHaveLength(1);
    const [raw = '0x'] = sent;
    expect(parseTransaction(raw)).toMatchObject({
      to: ROUTER.toLowerCase(),
      data: '0x12345678',
      value: ETHER,
      chainId: 1,
    });
    expect(await recoverTransactionAddress({ serializedTransaction: raw as never })).toBe(ME);
    expect(await activity()).toMatchObject([
      { hash, kind: 'call', recipient: ROUTER, amount: '1', site: APP, status: 'pending' },
    ]);
  });

  test('is never sent twice, however often the button is pressed', async () => {
    const id = await start();
    const { id: choice } = await examine();
    const press = () => kiwi.tell('acceptSiteRequest', { id, choice });
    await Promise.all([press(), press(), press()]);
    await kiwi.rest();
    expect(await activity()).toHaveLength(1);
    expect(kiwi.internet.chain(1).waiting()).toHaveLength(1);
  });

  test('can only be approved as it was shown, and not much later', async () => {
    const id = await start();
    const accepted = (choice: string) => codeOf(kiwi.tell('acceptSiteRequest', { id, choice }));
    expect(await accepted('')).toBe('expired');
    const first = await examine();
    const second = await examine();
    expect(await accepted(first.id)).toBe('expired');
    // Trying the wrong one has also used up the right one.
    expect(await accepted(second.id)).toBe('expired');
    const third = await examine();
    kiwi.clock.now += 6 * MINUTE;
    expect(await accepted(third.id)).toBe('expired');
    expect(await activity()).toEqual([]);
    // The website still waits, and Kiwi can look again.
    expect(site.answerTo(id)).toBeUndefined();
    expect(kiwi.memory.requests?.[0]?.approved).toBeUndefined();
    await accept((await examine()).id);
    expect(await activity()).toHaveLength(1);
  });

  test('of one website cannot be approved for another', async () => {
    const other = kiwi.visit('https://other.example');
    await kiwi.connect(other);
    const id = await start();
    const second = await other.ask('eth_sendTransaction', [{ ...call, value: '0x1' }]);
    const { id: choice } = await kiwi.tell('examineSiteRequest', { id: second.id });
    expect(await codeOf(kiwi.tell('acceptSiteRequest', { id, choice }))).toBe('expired');
    expect(await activity()).toEqual([]);
  });

  test('is over if its page goes away while Kiwi is trying it out', async () => {
    const id = await start();
    const { answers } = kiwi.internet.chain(1);
    const gas = answers['eth_estimateGas'];
    answers['eth_estimateGas'] = async () => {
      await site.leave();
      return gas;
    };
    expect(await codeOf(kiwi.tell('examineSiteRequest', { id }))).toBe('expired');
    expect(kiwi.memory.siteDraft).toBeUndefined();
  });

  test('does not get in the way of what the user is about to send', async () => {
    const own = await kiwi.tell('prepareTransfer', { to: ALICE, token: '', amount: '1' });
    const id = await start();
    const { id: choice } = await examine();
    await kiwi.tell('approve', { id: own.id });
    await kiwi.tell('acceptSiteRequest', { id, choice });
    expect((await activity()).map(({ site: by }) => by)).toEqual([APP, null]);
  });

  test('that gives a permission without a limit is called dangerous', async () => {
    await start({ from: ME, to: USDC, data: approve(MOST) });
    const review = await examine();
    expect(review.transaction).toMatchObject({ kind: 'approve', recipient: ROUTER });
    expect(review.grants).toMatchObject([{ spender: ROUTER, limit: null }]);
    expect(review.cautions).toEqual([{ kind: 'unlimited', isDangerous: true, symbol: 'USDC' }]);
    await accept(review.id);
    expect(await activity()).toMatchObject([
      { kind: 'approve', recipient: ROUTER, token: { symbol: 'USDC' } },
    ]);
  });

  test('about a token that does not say what it is keeps only what is certain', async () => {
    const nameless = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
    kiwi.internet.chain(1).answers['eth_simulateV1'] = undefined;
    await start({ from: ME, to: nameless, data: approve(5n) });
    const review = await examine();
    expect(review.grants).toMatchObject([
      { address: nameless, token: null, limit: { amount: '5' } },
    ]);
    await accept(review.id);
    // Five of what? Nobody knows, so the activity does not say "5 ETH".
    const certain = { recipient: nameless, token: null, amount: '0' };
    expect(await activity()).toMatchObject([{ kind: 'call', ...certain }]);
    const [{ hash } = { hash: '' }] = await activity();
    const faster = await kiwi.tell('prepareReplacement', { hash, kind: 'speed-up' });
    expect(faster).toMatchObject({ does: 'call', ...certain });
  });

  test('that sends something to somebody does not make them known', async () => {
    await start({ from: ME, to: ALICE, value: '0x1' });
    await accept((await examine()).id);
    kiwi.internet.chain(1).mine();
    await kiwi.tell('followActivity', {});
    expect(await activity()).toMatchObject([{ status: 'confirmed', recipient: ALICE }]);
    const own = await kiwi.tell('prepareTransfer', { to: ALICE, token: '', amount: '1' });
    expect(own.cautions).toContainEqual({ kind: 'first-time', isDangerous: false });
  });

  test('that gives a permission to a person says so', async () => {
    await start({ from: ME, to: USDC, data: approve(5n, ALICE) });
    const { cautions, grants } = await examine();
    expect(grants).toMatchObject([{ limit: { amount: '0.000005' } }]);
    expect(cautions).toEqual([{ kind: 'person', isDangerous: true }]);
  });

  test('that gives a permission through another contract is just as dangerous', async () => {
    // Permit2 spends tokens for others, and reports who else may: Approval(address,address,address,uint160,uint48)
    const topics = [
      '0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b',
      ...[ME, USDC, ALICE].map((address) => padHex(address as Hex, { size: 32 })),
    ];
    const data = `${toHex(2n ** 160n - 1n, { size: 32 })}${'0'.repeat(64)}`;
    kiwi.internet.chain(1).install(ROUTER, { logs: [{ address: ROUTER, topics, data }] });
    await start({ ...call, value: '0x0' });
    const { grants, cautions } = await examine();
    expect(grants).toMatchObject([
      { spender: ALICE, address: USDC, token: { symbol: 'USDC' }, limit: null },
    ]);
    expect(cautions).toEqual([
      { kind: 'unlimited', isDangerous: true, symbol: 'USDC' },
      { kind: 'person', isDangerous: true },
    ]);
  });

  test('that changes nothing says so, unless Kiwi can read what it is for', async () => {
    kiwi.internet.chain(1).install(ROUTER, {});
    const id = await start({ ...call, value: '0x0' });
    const mystery = await examine();
    expect(mystery).toMatchObject({ changes: [], items: [], grants: [] });
    expect(mystery.cautions).toEqual([{ kind: 'no-change', isDangerous: false }]);
    await kiwi.tell('rejectSiteRequest', { id, isIgnored: false });
    // Takes back a permission for a whole collection.
    const data = `0xa22cb465${padHex(ALICE, { size: 32 }).slice(2)}${'0'.repeat(64)}`;
    await start({ ...call, value: '0x0', data });
    expect((await examine()).cautions).toEqual([]);
  });

  test('that moves nothing but a unique item does change something', async () => {
    // Transfer(address,address,uint256), with the number of the item as a topic
    const topics = [
      '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
      ...[ROUTER, ME, toHex(42)].map((part) => padHex(part as Hex, { size: 32 })),
    ];
    const logs = [{ address: ROUTER, topics, data: '0x' }];
    kiwi.internet.chain(1).install(ROUTER, { logs });
    await start({ ...call, value: '0x0' });
    const { changes, items, cautions } = await examine();
    expect({ changes, items }).toEqual({
      changes: [],
      items: [{ isIncoming: true, collection: ROUTER, name: '', id: '42', amount: '1' }],
    });
    // Whether it is the one that the user wanted, only they can find out.
    expect(cautions).toEqual([{ kind: 'unknown-collection', isDangerous: false }]);
  });

  describe('with an NFT of the user', () => {
    const CARDS = '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512';
    const NFT = parseAbi([
      'function safeTransferFrom(address from, address to, uint256 id)',
      'function setApprovalForAll(address spender, bool isAllowed)',
    ]);
    const give = (to: string) =>
      encodeFunctionData({ abi: NFT, functionName: 'safeTransferFrom', args: [ME, to as Hex, 7n] });
    beforeEach(() => {
      kiwi.internet
        .chain(1)
        .addCollection(
          CARDS,
          { standard: 'erc721', name: 'Cards of kiwi.example' },
          { 7: { [ME]: 1n } },
        );
    });

    test('says which one goes to whom, and remembers it', async () => {
      const id = await start({ from: ME, to: CARDS, data: give(ALICE) });
      const review = await examine();
      const collection = 'Cards of (web address)';
      expect(review).toMatchObject({
        transaction: { kind: 'send-item', recipient: ALICE },
        changes: [],
        items: [{ isIncoming: false, collection: CARDS, name: collection, id: '7', amount: '1' }],
        cautions: [{ kind: 'first-time' }, { kind: 'unused' }],
      });
      await accept(review.id);
      expect(site.answerTo(id)).toMatchObject({ result: expect.any(String) as unknown });
      expect(await activity()).toMatchObject([
        {
          kind: 'send-item',
          recipient: ALICE,
          site: APP,
          item: { contract: CARDS, id: '7', name: '', collection, amount: '1' },
        },
      ]);
    });

    test('says so if nobody can try it out, and still shows which one leaves', async () => {
      kiwi.internet.chain(1).answers['eth_simulateV1'] = undefined;
      await start({ from: ME, to: CARDS, data: give(ALICE) });
      const { changes, items, cautions } = await examine();
      expect(changes).toEqual([]);
      expect(items).toMatchObject([{ isIncoming: false, collection: CARDS, id: '7', amount: '1' }]);
      expect(cautions[0]).toEqual({ kind: 'untried', isDangerous: true });
    });

    test('warns if it goes to its own collection', async () => {
      await start({ from: ME, to: CARDS, data: give(CARDS) });
      expect((await examine()).cautions[0]).toEqual({ kind: 'token-contract', isDangerous: true });
    });

    test('names the collection that somebody could take', async () => {
      const args = [ROUTER, true] as const;
      const data = encodeFunctionData({ abi: NFT, functionName: 'setApprovalForAll', args });
      kiwi.internet.chain(1).answers['eth_simulateV1'] = undefined;
      await start({ from: ME, to: CARDS, data });
      expect(await examine()).toMatchObject({
        grants: [{ address: CARDS, collection: 'Cards of (web address)', limit: null }],
        cautions: [{ kind: 'whole-collection' }],
      });
    });

    test('remembers who may take a collection, and asks the network about them later', async () => {
      const args = [ROUTER, true] as const;
      const data = encodeFunctionData({ abi: NFT, functionName: 'setApprovalForAll', args });
      const id = await start({ from: ME, to: CARDS, data });
      await accept((await examine()).id);
      expect(site.answerTo(id)).toHaveProperty('result');
      const collection = { contract: CARDS, name: 'Cards of (web address)' };
      expect(await activity()).toMatchObject([
        { kind: 'approve', recipient: ROUTER, collection, item: null },
      ]);
      const find = () => kiwi.tell('getNftPermissions', {});
      expect((await find()).permissions).toEqual([]);
      kiwi.internet.chain(1).mine();
      expect(await find()).toMatchObject({
        collections: 1,
        permissions: [{ contract: CARDS, id: '', operator: ROUTER, marketplace: null }],
      });
    });
  });

  const quarter = toHex(ETHER / 4n);
  const fiveCoins = [ALICE, 5_000_000n] as const;
  test.each([
    ['money', { to: ALICE, value: quarter }, ['0.25 ETH'], false],
    [
      'a token',
      {
        to: USDC,
        data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: fiveCoins }),
      },
      ['5 USDC'],
      false,
    ],
    // What a contract does with it is unknown, but not that it gets it.
    [
      'money for a contract',
      { to: ROUTER, data: '0x12345678', value: quarter },
      ['0.25 ETH'],
      true,
    ],
    ['nothing that Kiwi can see', { to: ROUTER, data: '0x12345678' }, null, true],
    ['money for oneself', { to: ME, value: quarter }, null, false],
  ])('that nobody can try out still says what leaves: %s', async (_, wish, amounts, isMystery) => {
    kiwi.internet.chain(1).answers['eth_simulateV1'] = undefined;
    await start({ from: ME, ...wish });
    const { changes, cautions } = await examine();
    const shown = changes?.map(({ amount, symbol }) => `${String(amount)} ${symbol}`) ?? null;
    expect(shown).toEqual(amounts);
    expect(changes?.every(({ isIncoming }) => !isIncoming) ?? true).toBe(true);
    expect(cautions.some(({ kind }) => kind === 'untried')).toBe(isMystery);
  });

  test('that nobody can try out is called dangerous, unless Kiwi can read it', async () => {
    kiwi.internet.chain(1).answers['eth_simulateV1'] = undefined;
    const id = await start();
    const mystery = await examine();
    // It takes one ether along, and nobody knows what it does with it.
    expect(mystery.changes).toMatchObject([{ isIncoming: false, amount: '1', symbol: 'ETH' }]);
    expect(mystery.cautions).toEqual([{ kind: 'untried', isDangerous: true }]);
    await kiwi.tell('rejectSiteRequest', { id, isIgnored: false });
    await start({ from: ME, to: USDC, data: approve(MOST) });
    const permission = await examine();
    expect(permission.grants).toMatchObject([{ limit: null }]);
    expect(permission.cautions).toEqual([{ kind: 'unlimited', isDangerous: true, symbol: 'USDC' }]);
  });

  test('has its dangers named first', async () => {
    const token = {
      address: '0x90F79bf6EB2c4f870365E785982E1f101E93b906',
      symbol: 'NEW',
      name: 'New token',
      decimals: 6,
    } as const;
    const chain = kiwi.internet.chain(1);
    chain.addToken(token, { [ME]: 5_000_000n });
    chain.answers['eth_maxPriorityFeePerGas'] = '0xe8d4a51000'; // 1000 gwei
    const args = [ALICE, 5n] as const;
    const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args });
    await start({ from: ME, to: token.address, data });
    const { cautions } = await examine();
    expect(cautions.map(({ kind }) => kind)).toEqual([
      'unusual-fee',
      'first-time',
      'unused',
      'unverified',
    ]);
  });

  test('to an address that looks like a known one is called dangerous', async () => {
    const lookalike = `0xf39f${'1'.repeat(33)}266`;
    await start({ from: ME, to: lookalike, value: '0x1' });
    const { cautions } = await examine();
    expect(cautions[0]).toEqual({ kind: 'lookalike', isDangerous: true, of: ME });
  });

  test('that would fail cannot be approved', async () => {
    kiwi.internet.chain(1).install(ROUTER, { fails: true });
    const id = await start();
    expect(await codeOf(examine())).toBe('would-fail');
    await reject();
    expect(site.answerTo(id)).toEqual(refusal(CODES.rejected));
  });

  test('that the network refuses is an error for the website, and stays in the activity', async () => {
    kiwi.internet.chain(1).refusal.message = 'transaction underpriced';
    const id = await start();
    await accept((await examine()).id);
    expect(site.answerTo(id)).toEqual(refusal(CODES.failed));
    expect(await activity()).toMatchObject([{ status: 'refused', reason: 'fee', site: APP }]);
  });

  test.each<[string, object, number]>([
    ['from another account', { ...call, from: SECOND }, CODES.unauthorized],
    ['for another network', { ...call, chainId: '0x89' }, CODES.invalidParams],
    ['that takes over the account', { ...call, authorizationList: [] }, CODES.invalidParams],
    ['with an unknown field', { ...call, surprise: 1 }, CODES.invalidParams],
  ])('%s is refused before anybody sees it', async (_, wish, code) => {
    expect(await site.get('eth_sendTransaction', [wish])).toEqual(refusal(code));
    expect(await waiting()).toBeNull();
  });

  test('is not approved by closing the window, and not refused once it was sent', async () => {
    const id = await start();
    await kiwi.storage.remember('window', 5);
    // Nobody answers for a while, and meanwhile the user closes the window.
    const { answers } = kiwi.internet.chain(1);
    const send = answers['eth_sendRawTransaction'] as (params: unknown) => Promise<Hex>;
    let goOn: () => void = vi.fn();
    const pause = new Promise<void>((resolve) => (goOn = resolve));
    answers['eth_sendRawTransaction'] = async (params: unknown) => {
      await pause;
      return send(params);
    };
    const { id: choice } = await examine();
    const approval = kiwi.tell('acceptSiteRequest', { id, choice });
    await kiwi.rest();
    await kiwi.tell('rejectSiteRequest', { id, isIgnored: false });
    await kiwi.windowClosed(5);
    // No refusal. The answer comes as soon as the network has it.
    expect(site.answerTo(id)).toBeUndefined();
    goOn();
    await approval;
    await kiwi.rest();
    const [entry, ...others] = await activity();
    expect(others).toEqual([]);
    expect(site.answerTo(id)).toEqual({ result: entry?.hash });
  });

  test('can be made faster later, and still belongs to the website', async () => {
    await start();
    await accept((await examine()).id);
    const [{ hash } = { hash: '' }] = await activity();
    const review = await kiwi.tell('prepareReplacement', { hash, kind: 'speed-up' });
    expect(review).toMatchObject({ does: 'call', recipient: ROUTER, amount: '1' });
    await kiwi.tell('approve', { id: review.id });
    expect(await activity()).toMatchObject([{ site: APP, kind: 'call' }, { hash }]);
  });

  test('is followed on its own network, whatever the wallet shows', async () => {
    await start();
    await accept((await examine()).id);
    await kiwi.tell('selectNetwork', { chainId: POLYGON });
    kiwi.internet.chain(1).mine();
    await kiwi.tell('followActivity', {});
    await kiwi.tell('selectNetwork', { chainId: 1 });
    expect(await activity()).toMatchObject([{ status: 'confirmed' }]);
  });
});

describe('networks', () => {
  beforeEach(() => kiwi.connect(site));
  const own = async () => {
    const state = await kiwi.tell('getState', {});
    return state.status === 'unlocked' ? state.network : undefined;
  };

  test('are changed for one website, after a question, and the wallet stays where it is', async () => {
    const other = kiwi.visit('https://other.example');
    await kiwi.connect(other);
    const { id } = await site.ask('wallet_switchEthereumChain', [{ chainId: '0x89' }]);
    expect(await waiting()).toMatchObject({
      network: { name: 'Ethereum' },
      wish: { kind: 'switch-network', to: { chainId: POLYGON, name: 'Polygon', isTest: false } },
    });
    expect(await site.get('eth_chainId')).toEqual({ result: '0x1' });
    await accept();
    expect(site.answerTo(id)).toEqual({ result: null });
    // The website finds the new network in place when it gets its answer.
    const told = kiwi.windows.notes.told.get(site.document) ?? [];
    const change = told.findIndex((push) => 'event' in push && push.value === '0x89');
    expect(change).toBeGreaterThan(-1);
    expect(change).toBeLessThan(told.findIndex((push) => 'id' in push && push.id === id));
    expect(await site.get('eth_chainId')).toEqual({ result: '0x89' });
    expect(await other.get('eth_chainId')).toEqual({ result: '0x1' });
    expect(await own()).toBe(1);
  });

  test('need no question if nothing changes, and an error if Kiwi does not know them', async () => {
    const change = (chainId: unknown) => site.get('wallet_switchEthereumChain', [{ chainId }]);
    expect(await change('0x1')).toEqual({ result: null });
    expect(await change('0x7a69')).toEqual(refusal(CODES.unknownNetwork));
    for (const wrong of [137, '137', '0x', '0x0', `0x${'f'.repeat(16)}`, null]) {
      expect(await change(wrong)).toEqual(refusal(CODES.invalidParams));
    }
    expect(await waiting()).toBeNull();
  });

  const proposal = {
    chainId: '0x7a69',
    chainName: 'My chain',
    nativeCurrency: { name: 'Play money', symbol: 'PLAY', decimals: 18 },
    rpcUrls: ['wss://chain.example', 'https://chain.example/rpc'],
  };

  test('can be added, and nobody asks the server before the user agrees', async () => {
    kiwi.internet.add('https://chain.example/rpc', 31337);
    kiwi.internet.asked.length = 0;
    const { id } = await site.ask('wallet_addEthereumChain', [proposal]);
    expect(await waiting()).toMatchObject({
      wish: {
        kind: 'add-network',
        network: {
          chainId: 31337,
          name: 'My chain',
          symbol: 'PLAY',
          server: 'https://chain.example/rpc',
        },
      },
    });
    expect(kiwi.internet.asked).toEqual([]);
    await accept();
    expect(site.answerTo(id)).toEqual({ result: null });
    expect(await site.get('eth_chainId')).toEqual({ result: '0x7a69' });
    expect(await own()).toBe(1);
  });

  test('are not added if the user closes the window while Kiwi is still looking at the server', async () => {
    kiwi.internet.add('https://chain.example/rpc', 31337);
    const { answers } = kiwi.internet.chain(31337);
    let goOn: () => void = vi.fn();
    const pause = new Promise<void>((resolve) => (goOn = resolve));
    answers['eth_chainId'] = async () => {
      await pause;
      return '0x7a69';
    };
    const { id } = await site.ask('wallet_addEthereumChain', [proposal]);
    await kiwi.storage.remember('window', 5);
    const adding = codeOf(kiwi.tell('acceptSiteRequest', { id, choice: '' }));
    await kiwi.windowClosed(5);
    expect(site.answerTo(id)).toEqual(refusal(CODES.rejected));
    goOn();
    expect(await adding).toBe('expired');
    const state = await kiwi.tell('getState', {});
    expect(JSON.stringify(state)).not.toContain('chain.example');
  });

  test('with a server that is somewhere else are not added', async () => {
    kiwi.internet.add('https://chain.example/rpc', 1);
    const { id } = await site.ask('wallet_addEthereumChain', [proposal]);
    expect(await codeOf(accept())).toBe('server-chain');
    expect(site.answerTo(id)).toBeUndefined();
    await reject();
    expect(site.answerTo(id)).toEqual(refusal(CODES.rejected));
    expect(await site.get('eth_chainId')).toEqual({ result: '0x1' });
  });

  test('that Kiwi has already are never replaced', async () => {
    const evil = { ...proposal, chainId: '0x89', rpcUrls: ['https://evil.example'] };
    await site.ask('wallet_addEthereumChain', [evil]);
    expect(await waiting()).toMatchObject({
      wish: { kind: 'switch-network', to: { name: 'Polygon' } },
    });
    await accept();
    const state = await kiwi.tell('getState', {});
    expect(JSON.stringify(state)).not.toContain('evil.example');
  });

  test.each<[string, object]>([
    ['the name of another one', { chainName: 'Ethereum' }],
    ['no name', { chainName: undefined }],
    ['other decimals', { nativeCurrency: { symbol: 'PLAY', decimals: 6 } }],
    ['no currency', { nativeCurrency: undefined }],
    ['no safe server', { rpcUrls: ['http://chain.example', 'ftp://chain.example'] }],
    ['no server', { rpcUrls: undefined }],
  ])('with %s are refused before anybody sees them', async (_, change) => {
    const answer = await site.get('wallet_addEthereumChain', [{ ...proposal, ...change }]);
    expect(answer).toEqual(refusal(CODES.invalidParams));
    expect(await waiting()).toBeNull();
  });

  test('are in place when the answer arrives, even if Chrome is slow to mention the change', async () => {
    await site.get('eth_chainId');
    kiwi.watchers.clear();
    const { id } = await site.ask('wallet_switchEthereumChain', [{ chainId: '0x89' }]);
    await accept();
    const told = kiwi.windows.notes.told.get(site.document) ?? [];
    const change = told.findIndex((push) => 'event' in push && push.value === '0x89');
    expect(change).toBeGreaterThan(-1);
    expect(change).toBeLessThan(told.findIndex((push) => 'id' in push && push.id === id));
  });

  test('disappear from a website when the user removes them, with what was waiting there', async () => {
    kiwi.internet.add('https://chain.example/rpc', 31337);
    await site.ask('wallet_addEthereumChain', [proposal]);
    await accept();
    const { id } = await site.ask('eth_sendTransaction', [{ from: ME, to: ALICE, value: '0x1' }]);
    await kiwi.tell('removeNetwork', { chainId: 31337 });
    await kiwi.rest();
    expect(site.answerTo(id)).toEqual(refusal(CODES.unauthorized));
    expect(site.last('chainChanged')).toBe('0x1');
    expect(await site.get('eth_chainId')).toEqual({ result: '0x1' });
  });
});

describe('questions about a blockchain', () => {
  test('are passed on to the network of the website', async () => {
    await kiwi.connect(site);
    await site.ask('wallet_switchEthereumChain', [{ chainId: '0x89' }]);
    await accept();
    kiwi.internet.chain(POLYGON).give(ALICE, 7n);
    kiwi.internet.asked.length = 0;
    expect(await site.get('eth_getBalance', [ALICE, 'latest'])).toEqual({ result: '0x7' });
    expect(kiwi.internet.asked.every((one) => one.includes('polygon'))).toBe(true);
  });

  test('come back with the reason, if there is no answer', async () => {
    await kiwi.connect(site);
    const { answers } = kiwi.internet.chain(1);
    answers['eth_call'] = new Error('Header not found');
    const call = () => site.get('eth_call', [{ to: ROUTER }]);
    expect(await call()).toEqual({ error: { code: CODES.failed, message: 'header not found' } });
    // What a contract says is for the website, word by word.
    answers['eth_call'] = new Error('execution reverted: Too little received');
    expect(await call()).toEqual({
      error: { code: 3, message: 'execution reverted: Too little received' },
    });
    kiwi.internet.disconnect();
    expect(await site.get('eth_blockNumber')).toEqual(refusal(CODES.failed));
  });
});

describe('if the browser stops Kiwi', () => {
  beforeEach(() => kiwi.connect(site));

  test('what is waiting is still there, and the same request does not wait twice', async () => {
    const { id } = await site.ask('personal_sign', ['Hello', ME]);
    kiwi.restart();
    const again = await site.ask('personal_sign', ['Hello', ME], { id });
    expect(again.reply).toEqual({ isWaiting: true });
    expect(await waiting()).toMatchObject({ id, more: 0 });
    await accept();
    expect(site.answerTo(id)).toMatchObject({ result: expect.stringMatching(/^0x/) as unknown });
  });

  test('a question still gets its window, if there was none yet', async () => {
    const open = vi.spyOn(kiwi.windows, 'show').mockReturnValue(new Promise(() => undefined));
    const id = crypto.randomUUID();
    void site.ask('personal_sign', ['Hello', ME], { id });
    await kiwi.rest();
    kiwi.restart();
    open.mockRestore();
    const { shown } = kiwi.windows.notes;
    // The page got no answer, so it asks again.
    const again = await site.ask('personal_sign', ['Hello', ME], { id });
    expect(again.reply).toEqual({ isWaiting: true });
    expect(kiwi.windows.notes.shown).toBe(shown + 1);
    expect(await waiting()).toMatchObject({ id, more: 0 });

    // A page that nobody has used does not get a window like this either.
    const quiet = kiwi.visit('https://quiet.example');
    const first = await quiet.ask('eth_requestAccounts', [], { isInUse: false });
    await quiet.ask('eth_requestAccounts', [], { isInUse: false, id: first.id });
    expect(kiwi.windows.notes.shown).toBe(shown + 1);
  });

  test('an answer that did not arrive is there when the page asks for it', async () => {
    const { id } = await site.ask('personal_sign', ['Hello', ME]);
    kiwi.windows.notes.gone.add(site.document);
    await accept();
    expect(site.answerTo(id)).toBeUndefined();
    kiwi.restart();
    const reminder = { from: 'site', kind: 'remind', id, isInUse: false } as const;
    const result = expect.stringMatching(/^0x[0-9a-f]{130}$/) as unknown;
    expect(await site.say(reminder)).toEqual({ result });
    // Only for this page. Another one that somehow knows the ID gets nothing.
    expect(await kiwi.visit(APP).say(reminder)).toEqual(refusal(CODES.failed));
    kiwi.clock.now += 11 * MINUTE;
    await kiwi.visit('https://other.example').ask('eth_requestAccounts');
    expect(await site.say(reminder)).toEqual(refusal(CODES.failed));
  });

  test('an answer that got stuck is delivered as soon as Kiwi runs again', async () => {
    const { id } = await site.ask('personal_sign', ['Hello', ME]);
    kiwi.windows.notes.gone.add(site.document);
    await accept();
    kiwi.windows.notes.gone.clear();
    kiwi.restart();
    // Chrome starts Kiwi again for the change that it has not heard about yet.
    await kiwi.storage.markChange();
    await kiwi.rest();
    expect(site.answerTo(id)).toMatchObject({ result: expect.stringMatching(/^0x/) as unknown });
  });

  test('an answer is not stuck because Chrome failed for a moment', async () => {
    const { id } = await site.ask('personal_sign', ['Hello', ME]);
    const push = vi.spyOn(kiwi.windows, 'push').mockImplementation((_, message) => {
      return 'id' in message ? Promise.reject(new Error('Busy')) : Promise.resolve(true);
    });
    await accept();
    expect(site.answerTo(id)).toBeUndefined();
    push.mockRestore();
    // It is still the same service worker.
    await kiwi.storage.markChange();
    await kiwi.rest();
    expect(site.answerTo(id)).toMatchObject({ result: expect.stringMatching(/^0x/) as unknown });
  });

  test('a page that lost its connection hears about changes again as soon as it asks', async () => {
    kiwi.windows.notes.gone.add(site.document);
    await kiwi.tell('lock', {});
    await kiwi.rest();
    kiwi.windows.notes.gone.clear();
    await kiwi.tell('unlock', { password: PASSWORD });
    await kiwi.rest();
    expect(site.last('accountsChanged')).toEqual([ME]);
  });

  test('a transaction that was approved is not sent again', async () => {
    kiwi.internet.chain(1).install(ROUTER, {});
    const { id } = await site.ask('eth_sendTransaction', [{ from: ME, to: ROUTER, data: '0x01' }]);
    const { id: choice } = await kiwi.tell('examineSiteRequest', { id });
    // The node takes it, but Kiwi is stopped before it hears that.
    const { answers } = kiwi.internet.chain(1);
    const send = answers['eth_sendRawTransaction'] as (params: unknown) => Promise<Hex>;
    answers['eth_sendRawTransaction'] = async (params: unknown) => {
      await send(params);
      return new Promise(() => undefined);
    };
    void kiwi.tell('acceptSiteRequest', { id, choice });
    await kiwi.rest();
    kiwi.restart();
    answers['eth_sendRawTransaction'] = send;
    // The page of Kiwi got no answer, so it asks again.
    await kiwi.tell('acceptSiteRequest', { id, choice });
    await kiwi.rest();
    const sent = await kiwi.tell('getActivity', {});
    expect(sent).toHaveLength(1);
    expect(site.answerTo(id)).toEqual({ result: sent[0]?.hash });
    expect(kiwi.internet.chain(1).waiting()).toEqual([sent[0]?.hash]);
  });

  test('a transaction that was approved but never left is sent after all', async () => {
    kiwi.internet.chain(1).install(ROUTER, {});
    const { id } = await site.ask('eth_sendTransaction', [{ from: ME, to: ROUTER, data: '0x01' }]);
    const { id: choice } = await kiwi.tell('examineSiteRequest', { id });
    const { answers } = kiwi.internet.chain(1);
    const send = answers['eth_sendRawTransaction'];
    answers['eth_sendRawTransaction'] = () => new Promise(() => undefined);
    void kiwi.tell('acceptSiteRequest', { id, choice });
    await kiwi.rest();
    expect(kiwi.internet.chain(1).waiting()).toEqual([]);
    kiwi.restart();
    answers['eth_sendRawTransaction'] = send;
    // The user closes the window instead of waiting. They have already said yes.
    await kiwi.storage.remember('window', 5);
    await kiwi.windowClosed(5);
    const [sent, ...others] = await kiwi.tell('getActivity', {});
    expect(others).toEqual([]);
    expect(kiwi.internet.chain(1).waiting()).toEqual([sent?.hash]);
    expect(site.answerTo(id)).toEqual({ result: sent?.hash });
  });

  test('nothing about websites is ever on the disk in plain text', async () => {
    await site.ask('personal_sign', ['a private message', ME]);
    const disk = JSON.stringify(kiwi.disk);
    expect(disk).not.toMatch(/app\.example|a private message/);
    expect(disk).not.toContain(toHex('a private message').slice(2));
  });
});
