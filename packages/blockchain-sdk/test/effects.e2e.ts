// What a transaction would do, compared with what it does on a real node. Run with `pnpm test:e2e`.

import type { Address, Hex } from '@kiwi-wallet/shared-types';
import { encodeFunctionData, parseAbi } from 'viem';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { parsePrivateKey, Signer } from '../../wallet-core/src/signer.ts';
import foundry from '../../wallet-core/test/vectors/foundry.json' with { type: 'json' };
import {
  broadcast,
  checkProgress,
  Connections,
  describeTransaction,
  type Effects,
  findEffects,
  getBalances,
  prepareCall,
  readCall,
} from '../src/index.ts';
import { type Anvil, startAnvil } from './anvil.ts';
import contracts from './contracts/test-tokens.json' with { type: 'json' };

const CHAIN = { chainId: 31337, symbol: 'ETH' };
const signer = new Signer(parsePrivateKey(foundry.accounts[0]?.privateKey ?? ''));
const ME = signer.address;
const SOMEONE = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const MOST = 2n ** 256n - 1n;
const ABI = parseAbi([
  'function approve(address spender, uint256 value)',
  'function approve(address token, address spender, uint160 amount, uint48 expiration)',
  'function transferFrom(address from, address to, uint160 amount, address token)',
  'function sell(address token, uint256 amount)',
  'function claim(address token)',
  'function make(uint256 id)',
  'function give(address to, uint256 id)',
  'function setApprovalForAll(address spender, bool isApproved)',
]);

let anvil: Anvil;
let ask: ReturnType<Connections['to']>;
/** Nothing is there until the first contract exists. */
let token: Address = SOMEONE;
let app: Address;
let items: Address;

beforeAll(async () => {
  anvil = await startAnvil();
  ask = new Connections().to({ name: 'Test chain', servers: [anvil.url], ...CHAIN });
  token = await deploy(contracts.Shared);
  app = await deploy(contracts.App);
  items = await deploy(contracts.Items);
  await anvil.rpc('anvil_setBalance', app, '0x56bc75e2d63100000');
});
afterAll(() => {
  anvil.stop();
});

async function deploy(data: string): Promise<Address> {
  const { transaction } = await send({ from: ME, data });
  const { recipient } = describeTransaction(transaction);
  // Kiwi knows the address of a new contract before it exists.
  expect(await anvil.rpc('eth_getCode', recipient, 'latest')).not.toBe('0x');
  return recipient;
}

/** Each function has other arguments. A wrong one does not get past the node. */
const encode = encodeFunctionData as (wish: {
  abi: typeof ABI;
  functionName: string;
  args: unknown[];
}) => Hex;
const call = (to: Address, functionName: string, args: unknown[]) => ({
  from: ME,
  to,
  data: encode({ abi: ABI, functionName, args }),
});

const prepare = async (input: object) => {
  const { transaction, ...costs } = await prepareCall(ask, CHAIN, readCall(input), 0);
  const effects = await findEffects(ask, transaction, [token]);
  return { transaction, effects, ...costs };
};

const balances = async () => {
  const { native, tokens } = await getBalances(ask, ME, [token]);
  return { native, token: tokens[0] ?? 0n };
};

/** Sends it for real, and says what has changed apart from the fee. */
async function send(input: object) {
  const prepared = await prepare(input);
  const before = await balances();
  const { raw, hash } = signer.signTransaction(prepared.transaction, CHAIN.chainId);
  expect(await broadcast(ask, raw, hash)).toEqual({ status: 'sent' });
  for (;;) {
    const sent = { hash, from: ME, nonce: prepared.transaction.nonce };
    const progress = await checkProgress(ask, sent);
    if (progress.status === 'waiting') continue;
    expect(progress.status).toBe('confirmed');
    const paid = 'fee' in progress ? progress.fee : 0n;
    const after = await balances();
    const really = {
      native: after.native - before.native + paid,
      token: after.token - before.token,
    };
    return { ...prepared, really };
  }
}

const changeOf = (effects: Effects | null, of: Address | null) =>
  effects?.changes.find((change) => change.token === of)?.amount ?? 0n;

test('a permission without a limit is found, and nothing leaves yet', async () => {
  const { effects, really } = await send(call(token, 'approve', [app, MOST]));
  expect(effects).toEqual({
    changes: [],
    items: [],
    grants: [{ kind: 'token', token, spender: app, amount: MOST }],
  });
  expect(really).toEqual({ native: 0n, token: 0n });
});

test('a permission in a contract like Permit2 is found, and somebody can really use it', async () => {
  const keeper = await deploy(contracts.Keeper);
  await send(call(token, 'approve', [keeper, MOST]));
  const amount = 2n ** 160n - 1n;
  const { effects, really } = await send(call(keeper, 'approve', [token, SOMEONE, amount, 0]));
  expect(effects).toEqual({
    changes: [],
    items: [],
    grants: [{ kind: 'token', token, spender: SOMEONE, amount }],
  });
  expect(really).toEqual({ native: 0n, token: 0n });

  const before = await balances();
  const { data } = call(keeper, 'transferFrom', [ME, SOMEONE, 7n, token]);
  await anvil.rpc('eth_sendTransaction', { from: SOMEONE, to: keeper, data });
  await anvil.mine();
  expect(await balances()).toEqual({ ...before, token: before.token - 7n });
});

test('a permission is found even if the token does not report it', async () => {
  const quiet = await deploy(contracts.Quiet);
  const { effects } = await prepare(call(quiet, 'approve', [app, 5n]));
  expect(effects?.grants).toEqual([{ kind: 'token', token: quiet, spender: app, amount: 5n }]);
});

test('a trade says exactly what leaves and what arrives', async () => {
  const { effects, really } = await send(call(app, 'sell', [token, 5_000_000n]));
  expect(really).toEqual({ native: 5_000_000n * 10n ** 9n, token: -5_000_000n });
  expect(changeOf(effects, null)).toBe(really.native);
  expect(changeOf(effects, token)).toBe(really.token);
});

test('a present that takes everything is called what it is', async () => {
  const { token: owned } = await balances();
  const { effects, transaction } = await prepare(call(app, 'claim', [token]));
  expect(describeTransaction(transaction)).toMatchObject({ kind: 'call', recipient: app });
  expect(effects?.changes).toEqual([{ token, amount: -owned }]);
});

test('nothing that would fail is prepared', async () => {
  await send(call(token, 'approve', [app, 0n]));
  await expect(prepare(call(app, 'claim', [token]))).rejects.toMatchObject({ code: 'would-fail' });
});

test('nothing that takes more than there is gets prepared either, and Kiwi says why', async () => {
  const { native } = await balances();
  const wish = { from: ME, to: SOMEONE, value: `0x${(native + 1n).toString(16)}` };
  await expect(prepare(wish)).rejects.toMatchObject({
    code: 'not-enough',
    message: expect.stringMatching(/^This takes \d+\.\d+ ETH, and you have \d+\.\d+\.$/) as string,
  });
});

test('unique items are named when they leave or arrive', async () => {
  const collection = items;
  expect((await send(call(items, 'make', [42n]))).effects?.items).toEqual([
    { collection, id: 42n, amount: 1n, isIncoming: true },
  ]);
  expect((await prepare(call(items, 'approve', [app, 42n]))).effects?.grants).toEqual([
    { kind: 'item', token: items, spender: app, id: 42n },
  ]);
  expect((await prepare(call(items, 'setApprovalForAll', [app, true]))).effects?.grants).toEqual([
    { kind: 'all', token: items, spender: app },
  ]);
  expect((await send(call(items, 'give', [SOMEONE, 42n]))).effects?.items).toEqual([
    { collection, id: 42n, amount: 1n, isIncoming: false },
  ]);
});

test('the website can ask for more gas, but not for less', async () => {
  const wish = call(token, 'approve', [app, 1n]);
  const usual = (await prepare(wish)).transaction.gas;
  expect((await prepare({ ...wish, gas: '0xf4240' })).transaction.gas).toBe(1_000_000n);
  expect((await prepare({ ...wish, gas: '0x1' })).transaction.gas).toBe(usual);
  // The fee has to be there for all of it.
  const { highestFee } = await prepare({ ...wish, gas: '0xf4240' });
  await anvil.rpc('anvil_setBalance', ME, `0x${(highestFee / 2n).toString(16)}`);
  await expect(prepare({ ...wish, gas: '0xf4240' })).rejects.toMatchObject({
    code: 'not-enough-for-fee',
  });
});
