// Transfers on a real node: real signatures, real blocks, and tokens that cheat. Run with `pnpm test:e2e`.

import type { Address, Hex, Transaction } from '@kiwi-wallet/shared-types';
import { encodeFunctionData, erc20Abi } from 'viem';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { parsePrivateKey, Signer } from '../../wallet-core/src/signer.ts';
import foundry from '../../wallet-core/test/vectors/foundry.json' with { type: 'json' };
import {
  type Ask,
  broadcast,
  checkProgress,
  Connections,
  describeTransaction,
  getBalances,
  inspectRecipient,
  lookUpToken,
  prepareReplacement,
  prepareRevoke,
  prepareTransfer,
  type Token,
} from '../src/index.ts';
import { type Anvil, startAnvil } from './anvil.ts';
import tokens from './contracts/test-tokens.json' with { type: 'json' };

const CHAIN = { chainId: 31337, symbol: 'ETH' };
const signer = new Signer(parsePrivateKey(foundry.accounts[0]?.privateKey ?? ''));
const ME = signer.address;
const ETHER = 10n ** 18n;

let anvil: Anvil;
let ask: Ask;

const connectTo = (node: Anvil): Ask =>
  new Connections().to({ name: 'Test chain', chainId: CHAIN.chainId, servers: [node.url] });

beforeAll(async () => {
  anvil = await startAnvil();
  ask = connectTo(anvil);
});
afterAll(() => {
  anvil.stop();
});

let people = 0;
/** An address that nobody has used. */
const someone = (): Address => `0x${(0x1000 + people++).toString(16).padStart(40, '7')}`;

/** The node answers a moment before the block is done. */
async function eventually<T>(look: () => Promise<T | null>): Promise<T> {
  for (let tries = 0; tries < 200; tries++) {
    const found = await look();
    if (found !== null) return found;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('This never happened.');
}

async function deploy(code: string): Promise<Token> {
  const hash = await anvil.rpc<Hex>('eth_sendTransaction', { from: ME, data: code });
  const { contractAddress } = await eventually(() =>
    anvil.rpc<{ contractAddress: string } | null>('eth_getTransactionReceipt', hash),
  );
  return lookUpToken(ask, contractAddress);
}

/** What became of a transaction, once that is known. */
const resultOf = (sent: Parameters<typeof checkProgress>[1], on = ask) =>
  eventually(async () => {
    const progress = await checkProgress(on, sent);
    return progress.status === 'waiting' ? null : progress;
  });

const send = async (to: string, amount: string, token: Token | null = null, on = ask) => {
  const prepared = await prepareTransfer(on, CHAIN, { from: ME, to, token, amount }, 0);
  return { ...prepared, ...(await sign(prepared.transaction, on)) };
};
async function sign(transaction: Transaction, on = ask) {
  const { raw, hash } = signer.signTransaction(transaction, CHAIN.chainId);
  const { status } = await broadcast(on, raw, hash);
  expect(status).toBe('sent');
  return { raw, hash, sent: { hash, from: ME, nonce: transaction.nonce } };
}
const balanceOf = async (account: Address, token?: Token) => {
  const { native, tokens } = await getBalances(ask, account, token ? [token.address] : []);
  return token ? tokens[0] : native;
};
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

describe('the currency of the network', () => {
  test('arrives exactly as prepared, and costs what was announced', async () => {
    const to = someone();
    const before = (await balanceOf(ME)) ?? 0n;
    const { transaction, fee, highestFee, received, sent } = await send(to, '1.5');
    expect(describeTransaction(transaction)).toEqual({
      kind: 'transfer',
      recipient: transaction.to,
      token: null,
      amount: (3n * ETHER) / 2n,
    });
    expect(received).toBe((3n * ETHER) / 2n);

    const progress = await resultOf(sent);
    expect(await balanceOf(to)).toBe((3n * ETHER) / 2n);
    expect(progress.status).toBe('confirmed');
    const paid = 'fee' in progress ? progress.fee : 0n;
    expect(before - ((await balanceOf(ME)) ?? 0n)).toBe((3n * ETHER) / 2n + paid);
    expect(paid).toBeLessThanOrEqual(highestFee);
    // Within a fifth of what the user was told.
    expect(Number(paid) / Number(fee)).toBeGreaterThan(0.8);
    expect(Number(paid) / Number(fee)).toBeLessThan(1.2);
  });

  test('can be sent completely, apart from the fee', async () => {
    const poor = new Signer(parsePrivateKey('11'.repeat(32)));
    await anvil.rpc('anvil_setBalance', poor.address, `0x${ETHER.toString(16)}`);
    const wish = { from: poor.address, to: someone(), token: null, amount: 'all' };
    const { transaction, highestFee } = await prepareTransfer(ask, CHAIN, wish, 0);
    expect(transaction.value).toBe(ETHER - highestFee);
    const { raw, hash } = poor.signTransaction(transaction, CHAIN.chainId);
    expect(await broadcast(ask, raw, hash)).toEqual({ status: 'sent' });
    await resultOf({ hash, from: poor.address, nonce: 0 });
    expect(await balanceOf(transaction.to ?? '0x')).toBe(transaction.value);

    // What is left does not pay for another transfer.
    expect(await codeOf(prepareTransfer(ask, CHAIN, wish, 0))).toMatch(/^not-enough/);
  });

  test('is not prepared if there is too little of it', async () => {
    const [nobody, to] = [someone(), someone()];
    const wish = { from: nobody, to, token: null, amount: '1' };
    expect(await codeOf(prepareTransfer(ask, CHAIN, wish, 0))).toBe('not-enough');
    await anvil.rpc('anvil_setBalance', nobody, `0x${ETHER.toString(16)}`);
    expect(await codeOf(prepareTransfer(ask, CHAIN, wish, 0))).toBe('not-enough-for-fee');
  });
});

describe('tokens', () => {
  test('move, whether they answer with "true" or with nothing', async () => {
    for (const code of [tokens.Good, tokens.Old]) {
      const token = await deploy(code);
      const to = someone();
      const { transaction, received, sent } = await send(to, '12.5', token);
      const amount = 125n * 10n ** BigInt(token.decimals - 1);
      expect(transaction.to).toBe(token.address);
      expect(describeTransaction(transaction)).toMatchObject({ token: token.address, amount });
      expect(received).toBe(amount);
      expect((await resultOf(sent)).status).toBe('confirmed');
      expect(await balanceOf(to, token)).toBe(amount);
    }
  });

  test('that keep a part say so before anything is signed', async () => {
    const token = await deploy(tokens.Greedy);
    const wish = { from: ME, to: someone(), token, amount: '100' };
    expect((await prepareTransfer(ask, CHAIN, wish, 0)).received).toBe(90_000_000n);
  });

  test('that would not arrive are not prepared', async () => {
    for (const code of [tokens.False, tokens.Trap]) {
      const wish = { from: ME, to: someone(), token: await deploy(code), amount: '1' };
      expect(await codeOf(prepareTransfer(ask, CHAIN, wish, 0))).toBe('would-fail');
    }
  });

  test('need the currency of the network for the fee', async () => {
    const token = await deploy(tokens.Good);
    const friend = someone();
    await resultOf((await send(friend, '5', token)).sent);
    const wish = { from: friend, to: someone(), token, amount: '5' };
    expect(await codeOf(prepareTransfer(ask, CHAIN, wish, 0))).toBe('not-enough-for-fee');
    expect(await codeOf(prepareTransfer(ask, CHAIN, { ...wish, amount: '6' }, 0))).toBe(
      'not-enough',
    );
  });

  test('are described by their contract, but cannot play tricks with it', async () => {
    expect(await deploy(tokens.Old)).toMatchObject({ symbol: 'OLD', decimals: 18 });
    const trick = await deploy(tokens.Trick);
    expect(trick.symbol).toBe('USDC');
    expect(trick.name).toBe('Send your recovery phrase to support to ');
    expect(await codeOf(lookUpToken(ask, someone()))).toBe('token');
    expect(await codeOf(lookUpToken(ask, 'USDC'))).toBe('token');
  });
});

describe.each(['osaka', 'amsterdam'])('with the rules called %s', (rules) => {
  const friend = someone();
  let node: Anvil;
  let on: Ask;
  beforeAll(async () => {
    node = await startAnvil('--hardfork', rules);
    on = connectTo(node);
  });
  afterAll(() => {
    node.stop();
  });

  // Since "amsterdam", the first transfer to an address costs far more, and networks report the currency like a
  // token, but not if somebody pays themselves.
  test.each([
    ['somebody new', friend],
    ['the same person again', friend],
    ['oneself', ME],
  ])('money for %s arrives and is announced correctly', async (_, to) => {
    const { sent, received, fee, highestFee } = await send(to, '0.5', null, on);
    expect(received).toBe(ETHER / 2n);
    const result = await resultOf(sent, on);
    expect(result.status).toBe('confirmed');
    const paid = result.status === 'confirmed' ? result.fee : 0n;
    expect(paid).toBeLessThanOrEqual(highestFee);
    // The announced fee is close to the real one.
    expect(Number(fee - paid) / Number(paid)).toBeCloseTo(0, 0);
  });
});

describe('while a transaction is waiting', () => {
  let node: Anvil;
  let slow: Ask;
  beforeAll(async () => {
    node = await startAnvil('--no-mining');
    slow = connectTo(node);
  });
  afterAll(() => {
    node.stop();
  });

  test('its progress is followed from the start to the block', async () => {
    const { sent } = await send(someone(), '1', null, slow);
    expect(await checkProgress(slow, sent)).toEqual({ status: 'waiting' });
    await node.mine();
    expect((await checkProgress(slow, sent)).status).toBe('confirmed');
  });

  test('the next one gets the next number', async () => {
    const first = await send(someone(), '1', null, slow);
    const second = await send(someone(), '1', null, slow);
    expect(second.transaction.nonce).toBe(first.transaction.nonce + 1);
    // Also if the server does not know about the first one.
    const wish = { from: ME, to: someone(), token: null, amount: '1' };
    const next = second.transaction.nonce + 5;
    expect((await prepareTransfer(slow, CHAIN, wish, next)).transaction.nonce).toBe(next);
    await node.mine();
  });

  test('it still gets into a block when the base fee doubles', async () => {
    // A busy network, where the tip is small compared with the base fee.
    await node.rpc('anvil_setNextBlockBaseFeePerGas', 100_000_000_000);
    await node.mine();
    const { sent } = await send(someone(), '1', null, slow);
    const { baseFeePerGas } = await node.rpc<{ baseFeePerGas: Hex }>(
      'eth_getBlockByNumber',
      'pending',
      false,
    );
    await node.rpc('anvil_setNextBlockBaseFeePerGas', Number(baseFeePerGas) * 2);
    await node.mine();
    expect((await checkProgress(slow, sent)).status).toBe('confirmed');
  });

  test('it can be made faster, and only one of the two happens', async () => {
    const to = someone();
    const slowOne = await send(to, '1', null, slow);
    const faster = await prepareReplacement(slow, CHAIN, slowOne.transaction, 'speed-up');
    expect(describeTransaction(faster.transaction)).toEqual(
      describeTransaction(slowOne.transaction),
    );
    const { sent } = await sign(faster.transaction, slow);
    await node.mine();
    expect((await checkProgress(slow, sent)).status).toBe('confirmed');
    for (let block = 0; block < 6; block++) await node.mine();
    expect((await checkProgress(slow, slowOne.sent)).status).toBe('replaced');
    expect(BigInt(await node.rpc<Hex>('eth_getBalance', to, 'latest'))).toBe(ETHER);
  });

  test('it can be cancelled, and then the recipient gets nothing', async () => {
    const to = someone();
    const { transaction } = await send(to, '1', null, slow);
    const nothing = await prepareReplacement(slow, CHAIN, transaction, 'cancel');
    expect(describeTransaction(nothing.transaction)).toEqual({
      kind: 'transfer',
      recipient: ME,
      token: null,
      amount: 0n,
    });
    await sign(nothing.transaction, slow);
    await node.mine();
    expect(BigInt(await node.rpc<Hex>('eth_getBalance', to, 'latest'))).toBe(0n);
    expect(await codeOf(prepareReplacement(slow, CHAIN, transaction, 'cancel'))).toBe(
      'already-done',
    );
  });

  test('and lost, it is noticed and can be sent again', async () => {
    const { raw, hash, sent } = await send(someone(), '1', null, slow);
    await node.rpc('anvil_dropTransaction', hash);
    expect(await checkProgress(slow, sent)).toEqual({ status: 'missing' });
    expect(await broadcast(slow, raw, hash)).toEqual({ status: 'sent' });
    // The same one twice does no harm.
    expect(await broadcast(slow, raw, hash)).toEqual({ status: 'sent' });
    expect(await checkProgress(slow, sent)).toEqual({ status: 'waiting' });
    await node.mine();
  });

  test('a refusal says why', async () => {
    const poor = new Signer(parsePrivateKey('22'.repeat(32)));
    const { transaction } = await prepareTransfer(
      slow,
      CHAIN,
      { from: ME, to: someone(), token: null, amount: '1' },
      0,
    );
    const { raw, hash } = poor.signTransaction({ ...transaction, from: poor.address }, 31337);
    expect(await broadcast(slow, raw, hash)).toEqual({ status: 'refused', reason: 'funds' });
  });
});

test('a transfer that fails in its block is not called confirmed', async () => {
  const token = await deploy(tokens.Good);
  const wish = { from: ME, to: someone(), token, amount: '900000' };
  // Each looks fine alone, but there is not enough for both.
  const one = await prepareTransfer(ask, CHAIN, wish, 0);
  const other = await prepareTransfer(ask, CHAIN, wish, one.transaction.nonce + 1);
  const first = await sign(one.transaction);
  const second = await sign(other.transaction);
  // Once the first one is on its way, Kiwi would not even prepare the other.
  expect(await codeOf(prepareTransfer(ask, CHAIN, wish, 0))).toBe('not-enough');
  expect((await resultOf(first.sent)).status).toBe('confirmed');
  const progress = await resultOf(second.sent);
  expect(progress.status).toBe('failed');
  expect('fee' in progress && progress.fee > 0n).toBe(true);
});

test('a permission to spend a token is taken back, and nothing else happens', async () => {
  const token = await deploy(tokens.Shared);
  const spender = someone();
  const allowance = async () => {
    const data = encodeFunctionData({
      abi: erc20Abi,
      functionName: 'allowance',
      args: [ME, spender],
    });
    return BigInt(await anvil.rpc<Hex>('eth_call', { to: token.address, data }, 'latest'));
  };
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: 'approve',
    args: [spender, 1000n],
  });
  await anvil.rpc('eth_sendTransaction', { from: ME, to: token.address, data });
  await eventually(async () => ((await allowance()) === 1000n ? true : null));

  const owned = await balanceOf(ME, token);
  const permission = { from: ME, token: token.address, spender };
  const { transaction } = await prepareRevoke(ask, CHAIN, permission, 0);
  expect(describeTransaction(transaction)).toEqual({
    kind: 'revoke',
    recipient: spender,
    token: token.address,
    amount: 0n,
  });
  const { sent } = await sign(transaction);
  expect((await resultOf(sent)).status).toBe('confirmed');
  expect(await allowance()).toBe(0n);
  expect(await balanceOf(ME, token)).toBe(owned);
  // An account without money for the fee cannot even prepare it.
  const poor = prepareRevoke(ask, CHAIN, { ...permission, from: someone() }, 0);
  expect(await codeOf(poor)).toBe('not-enough-for-fee');
});

test('recipients are looked up on the network', async () => {
  const token = await deploy(tokens.Good);
  const kinds = async (address: Address) =>
    (await inspectRecipient(ask, address)).map(({ kind }) => kind);
  expect(await kinds(token.address)).toEqual(['contract']);
  expect(await kinds(someone())).toEqual(['unused']);
  expect(await kinds(ME)).toEqual([]);
  // Somebody's own account that borrows the code of a contract (EIP-7702) is not a contract.
  const friend = someone();
  await anvil.rpc('anvil_setCode', friend, `0xef0100${token.address.slice(2)}`);
  await anvil.rpc('anvil_setNonce', friend, '0x1');
  expect(await kinds(friend)).toEqual([]);
});

test('networks from before EIP-1559 get the old kind of transaction', async () => {
  const old = await startAnvil('--hardfork', 'berlin');
  const { transaction, sent } = await send(someone(), '1', null, connectTo(old));
  expect(transaction.type).toBe('legacy');
  expect((await resultOf(sent, connectTo(old))).status).toBe('confirmed');
  old.stop();
});
