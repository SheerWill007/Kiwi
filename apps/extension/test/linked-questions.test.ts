// @vitest-environment node
import {
  type Hex,
  parseTransaction,
  recoverMessageAddress,
  recoverTransactionAddress,
  recoverTypedDataAddress,
  toHex,
} from 'viem';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { App } from '../../../packages/walletconnect/test/fake-app.ts';
import { CODES } from '../src/page/wire.ts';
import {
  ALICE,
  BASE,
  codeOf,
  ETHER,
  ETHEREUM,
  type LinkedTools,
  MINUTE,
  openLinked,
} from './open-linked.ts';
import { type Kiwi, ME, PASSWORD, SECOND } from './open-sites.ts';

vi.mock('../../../packages/wallet-core/src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (await import('./fast-key.ts')).fastKey,
}));

let kiwi: Kiwi;
let tools: LinkedTools;
beforeEach(async () => {
  tools = await openLinked();
  ({ kiwi } = tools);
});
const waiting = () => tools.waiting();
const accept = (choice?: string) => tools.accept(choice);
const reject = (isIgnored?: boolean) => tools.reject(isIgnored);
const linked = () => tools.linked();
const soon = <T>(promise: Promise<T>) => tools.soon(promise);
const refusal = (code: number) => ({ error: expect.objectContaining({ code }) as unknown });

/** Notes every signed transaction that reaches a network. */
function watch(chainId: number): Hex[] {
  const { answers } = kiwi.internet.chain(chainId);
  const send = answers['eth_sendRawTransaction'] as (params: [Hex]) => Promise<Hex>;
  const sent: Hex[] = [];
  answers['eth_sendRawTransaction'] = (params: [Hex]) => {
    sent.push(params[0]);
    return send(params);
  };
  return sent;
}

describe('a connected app', () => {
  let app: App;
  beforeEach(async () => {
    app = await kiwi.link();
  });

  test('gets a signature if the user says yes', async () => {
    const answer = app.request('personal_sign', [toHex('Hello'), ME]);
    await kiwi.rest();
    expect(kiwi.windows.notes).toMatchObject({ shown: 2, waiting: 1 });
    expect(await waiting()).toMatchObject({
      asker: { kind: 'app', name: 'Swap', origin: 'https://swap.example' },
      account: ME,
      wish: { kind: 'message', text: 'Hello', cautions: [] },
    });
    expect(await soon(answer)).toBe('nothing yet');
    await accept();
    const { result } = (await answer) as { result: `0x${string}` };
    expect(await recoverMessageAddress({ message: 'Hello', signature: result })).toBe(ME);
  });

  test('hears that the user said no', async () => {
    const answer = app.request('personal_sign', [toHex('Hello'), ME]);
    await kiwi.rest();
    await reject();
    expect(await answer).toEqual(refusal(CODES.rejected));
  });

  test('gets typed data signed for the network that it names, and for no other', async () => {
    const data = (chainId: number) => ({
      domain: { name: 'Swap', chainId },
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'chainId', type: 'uint256' },
        ],
        Order: [{ name: 'amount', type: 'uint256' }],
      },
      primaryType: 'Order' as const,
      message: { amount: '5' },
    });
    const params = [ME, JSON.stringify(data(BASE))];
    const wrong = await app.request('eth_signTypedData_v4', params, { chain: 'eip155:1' });
    expect(wrong).toEqual(refusal(CODES.invalidParams));
    const answer = app.request('eth_signTypedData_v4', params, { chain: 'eip155:8453' });
    await kiwi.rest();
    expect(await waiting()).toMatchObject({ network: { chainId: BASE }, wish: { title: 'Order' } });
    await accept();
    const { result } = (await answer) as { result: `0x${string}` };
    const signed = { ...data(BASE), signature: result };
    expect(await recoverTypedDataAddress(signed as never)).toBe(ME);
  });

  test('sends a transaction on its network, after the user has seen what it does', async () => {
    kiwi.internet.chain(BASE).give(ME, 2n * ETHER);
    const sent = watch(BASE);
    const call = { from: ME, to: ALICE, value: toHex(ETHER) };
    const answer = app.request('eth_sendTransaction', [call], { chain: 'eip155:8453' });
    await kiwi.rest();
    const request = await waiting();
    expect(request).toMatchObject({ network: { name: 'Base' }, wish: { kind: 'transaction' } });
    const review = await kiwi.tell('examineSiteRequest', { id: request?.id ?? '' });
    expect(review).toMatchObject({
      transaction: { kind: 'send', recipient: ALICE, symbol: 'ETH' },
      changes: [{ isIncoming: false, amount: '1' }],
    });
    await accept(review.id);
    const { result } = (await answer) as { result: string };
    expect(kiwi.internet.chain(BASE).waiting()).toEqual([result]);
    const [raw = '0x'] = sent;
    expect(parseTransaction(raw)).toMatchObject({ chainId: BASE, value: ETHER });
    expect(await recoverTransactionAddress({ serializedTransaction: raw as never })).toBe(ME);

    await kiwi.tell('selectNetwork', { chainId: BASE });
    expect(await kiwi.tell('getActivity', {})).toMatchObject([
      { hash: result, site: 'https://swap.example', isClaimed: true },
    ]);
  });

  test('cannot get another transaction signed than the one that was shown', async () => {
    const other = await kiwi.link({ name: 'Other', url: 'https://swap.example' });
    const ask = async (from: App, value: bigint) => {
      const answer = from.request('eth_sendTransaction', [
        { from: ME, to: ALICE, value: toHex(value) },
      ]);
      await kiwi.rest();
      return answer;
    };
    void ask(app, 1n);
    await kiwi.rest();
    void ask(other, ETHER);
    await kiwi.rest();
    const first = await waiting();
    const all = kiwi.memory.requests ?? [];
    const second = all.find(({ ids: [id] }) => id !== first?.id)?.ids[0] ?? '';
    const review = await kiwi.tell('examineSiteRequest', { id: second });
    // Both say that they are the same website.
    const mixed = { id: first?.id ?? '', choice: review.id };
    expect(await codeOf(kiwi.tell('acceptSiteRequest', mixed))).toBe('expired');
    expect(kiwi.internet.chain(ETHEREUM).waiting()).toEqual([]);
  });

  test.each<[string, string, unknown, string, number]>([
    ['another account', 'personal_sign', ['0x00', SECOND], 'eip155:1', CODES.unauthorized],
    [
      'a transaction from another account',
      'eth_sendTransaction',
      [{ from: SECOND, to: ALICE }],
      'eip155:1',
      CODES.unauthorized,
    ],
    [
      'a network without permission',
      'personal_sign',
      ['0x00', ME],
      'eip155:137',
      CODES.unauthorized,
    ],
    ['a network of another kind', 'personal_sign', ['0x00', ME], 'solana:1', CODES.unauthorized],
    [
      'a transaction for another network',
      'eth_sendTransaction',
      [{ from: ME, to: ALICE, chainId: '0x89' }],
      'eip155:1',
      CODES.invalidParams,
    ],
    [
      'to hand the account over to a contract',
      'eth_sendTransaction',
      [{ from: ME, to: ALICE, authorizationList: [{}] }],
      'eip155:1',
      CODES.invalidParams,
    ],
    ['nothing in particular', 'personal_sign', {}, 'eip155:1', CODES.invalidParams],
    ['the state of the wallet', 'getState', {}, 'eip155:1', CODES.unsupported],
    ['a phrase', 'revealPhrase', { password: PASSWORD }, 'eip155:1', CODES.unsupported],
    ['the prototype', '__proto__', [], 'eip155:1', CODES.unsupported],
    ['something about a blockchain', 'eth_call', [{}], 'eip155:1', CODES.unsupported],
  ])('cannot ask for %s', async (_, method, params, chain, code) => {
    kiwi.internet.asked.length = 0;
    expect(await app.request(method, params, { chain })).toEqual(refusal(code));
    expect(kiwi.windows.notes.shown).toBe(1);
    expect(kiwi.internet.asked).toEqual([]);
  });

  test('asks one thing at a time', async () => {
    const first = app.request('personal_sign', ['0x01', ME]);
    await kiwi.rest();
    expect(await app.request('personal_sign', ['0x02', ME])).toEqual(refusal(CODES.busy));
    // Others do not have to wait for that.
    const other = await kiwi.app({ name: 'Other' });
    await kiwi.tell('linkApp', { link: other.link });
    expect(await waiting()).toMatchObject({ asker: { name: 'Swap' }, more: 1 });
    await accept();
    expect(await first).toMatchObject({ result: expect.any(String) as unknown });
    expect(await waiting()).toMatchObject({ asker: { name: 'Other' }, more: 0 });
  });

  test('is kept quiet like a website, once the user has said no three times', async () => {
    for (let time = 0; time < 3; time++) {
      const answer = app.request('personal_sign', ['0x01', ME]);
      await kiwi.rest();
      if (time > 0) expect(await waiting()).toMatchObject({ isInsistent: true });
      await reject();
      expect(await answer).toEqual(refusal(CODES.rejected));
    }
    const { shown } = kiwi.windows.notes;
    const quiet = app.request('personal_sign', ['0x01', ME]);
    await kiwi.rest();
    expect(kiwi.windows.notes).toMatchObject({ shown, waiting: 1 });
    expect(await waiting()).toBeNull();
    expect(await kiwi.tell('getState', {})).toMatchObject({ waiting: { name: 'Swap' } });
    await kiwi.tell('showSiteRequest', {});
    await reject(true);
    expect(await quiet).toEqual(refusal(CODES.rejected));
    // For an hour, nobody even hears of it.
    expect(await app.request('personal_sign', ['0x01', ME])).toEqual(refusal(CODES.rejected));
    expect(kiwi.windows.notes.waiting).toBe(0);
  });

  test('has to be answered in time', async () => {
    const expiry = Math.floor(kiwi.clock.now / 1000) + 300;
    const answer = app.request('personal_sign', ['0x01', ME], { expiry });
    await kiwi.rest();
    const { id = '' } = (await waiting()) ?? {};
    kiwi.clock.now += 5 * MINUTE;
    await kiwi.tell('acceptSiteRequest', { id, choice: '' });
    await kiwi.rest();
    expect(await answer).toEqual(refusal(8000));
    // One that arrives too late does not bother anybody.
    const { shown } = kiwi.windows.notes;
    expect(await app.request('personal_sign', ['0x01', ME], { expiry })).toEqual(refusal(8000));
    expect(kiwi.windows.notes.shown).toBe(shown);
  });

  test('hears of its transaction, even if its time ends while that is being sent', async () => {
    const expiry = Math.floor(kiwi.clock.now / 1000) + 300;
    const call = { from: ME, to: ALICE, value: toHex(ETHER) };
    const answer = app.request('eth_sendTransaction', [call], { expiry });
    await kiwi.rest();
    const { id = '' } = (await waiting()) ?? {};
    const review = await kiwi.tell('examineSiteRequest', { id });
    const chain = kiwi.internet.chain(ETHEREUM);
    const send = chain.answers['eth_sendRawTransaction'] as (params: [string]) => Promise<string>;
    // The user has decided in the last second, and the network takes its time.
    chain.answers['eth_sendRawTransaction'] = async (params: [string]) => {
      kiwi.clock.now += 5 * MINUTE;
      for (const watcher of kiwi.watchers) watcher();
      await new Promise((resolve) => setTimeout(resolve, 30));
      return send(params);
    };
    await kiwi.tell('acceptSiteRequest', { id, choice: review.id });
    await kiwi.rest();
    expect(await answer).toEqual({ result: chain.waiting()[0] });
  });

  test('gets an answer to a sign of life', async () => {
    expect(await app.say('wc_sessionPing')).toEqual({ result: true });
  });

  test.each(['wc_sessionUpdate', 'wc_sessionExtend', 'wc_sessionSettle', 'wc_sessionEvent', 'x'])(
    'cannot change what the user has allowed: %s',
    async (method) => {
      const before = await linked();
      const params = {
        namespaces: { eip155: { accounts: [`eip155:1:${SECOND}`] } },
        expiry: kiwi.clock.now,
      };
      expect(await app.say(method, params)).toEqual(refusal(CODES.unsupported));
      expect(await linked()).toEqual(before);
    },
  );

  test('is stopped if it says far more than any person could answer', async () => {
    const pings = Array.from({ length: 80 }, () => app.say('wc_sessionPing'));
    await kiwi.rest();
    expect(await soon(pings[50] as Promise<unknown>)).toEqual({ result: true });
    expect(await soon(pings.at(-1) as Promise<unknown>)).toBe('nothing yet');
    // Kiwi itself still works, and a minute later the app does as well.
    expect(await linked()).toHaveLength(1);
    kiwi.clock.now += MINUTE;
    expect(await app.say('wc_sessionPing')).toEqual({ result: true });
  });

  test('is asked about once, even if the relay delivers a question twice', async () => {
    const answer = app.request('personal_sign', [toHex('Once'), ME]);
    await kiwi.rest();
    const { relay } = kiwi.walletConnect;
    const question = relay.published.findLast(({ tag }) => tag === 1100);
    if (!question) throw new Error('Nothing was published.');
    relay.publish(question);
    await kiwi.rest();
    expect(kiwi.memory.requests).toHaveLength(1);
    await accept();
    expect(await answer).toMatchObject({ result: expect.any(String) as unknown });
    relay.publish(question);
    await kiwi.rest();
    expect(await waiting()).toBeNull();
    expect(kiwi.windows.notes.shown).toBe(2);
  });

  test('is asked about once, even if the app itself repeats its question', async () => {
    const id = kiwi.clock.now * 1000 + 500;
    const ask = () => app.request('personal_sign', [toHex('Once'), ME], { id });
    void ask();
    await kiwi.rest();
    const again = ask();
    expect(await soon(again)).toBe('nothing yet');
    expect(kiwi.memory.requests).toHaveLength(1);
    await accept();
    expect(await again).toMatchObject({ result: expect.any(String) as unknown });
  });

  test('cannot speak for another app', async () => {
    const other = await kiwi.link({ name: 'Other' });
    const { relay } = kiwi.walletConnect;
    const before = relay.published.length;
    void app.request('personal_sign', ['0x01', ME]);
    await kiwi.rest();
    await reject();
    const stolen = relay.published.slice(before).find(({ tag }) => tag === 1100);
    // The key of one line does not fit on the other.
    relay.publish({
      topic: other.session?.topic ?? '',
      message: stolen?.message ?? '',
      tag: 1,
      ttl: 1,
    });
    relay.publish({ topic: other.session?.topic ?? '', message: 'AAAA', tag: 1, ttl: 1 });
    await kiwi.rest();
    expect(await waiting()).toBeNull();
    expect(await other.say('wc_sessionPing')).toEqual({ result: true });
  });
});
