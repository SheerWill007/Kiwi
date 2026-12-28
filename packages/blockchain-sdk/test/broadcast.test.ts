import type { Hex } from '@kiwi-wallet/shared-types';
import { afterEach, describe, expect, test } from 'vitest';

import { broadcast, checkProgress } from '../src/broadcast.ts';
import { Connections } from '../src/connections.ts';
import { type Answers, error, type FakeServer, fakeServer } from './fake-server.ts';

const HASH: Hex = `0x${'ab'.repeat(32)}`;
const RAW: Hex = '0x02f8';
const FROM = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

const open: FakeServer[] = [];
afterEach(() => {
  for (const server of open.splice(0)) server.close();
});
/** A network with one server for each set of answers. A server without answers says nothing at all. */
async function network(...all: (Answers | null)[]) {
  for (const answers of all) {
    const silent = { instead: () => undefined };
    open.push(await fakeServer({ eth_chainId: '0x1', ...answers }, answers ? {} : silent));
  }
  const servers = open.map(({ url }) => url);
  return new Connections({ timeout: 1000 }).to({ name: 'Ethereum', chainId: 1, servers });
}
const send = (answer: unknown) => ({ eth_sendRawTransaction: answer });

describe('sending', () => {
  const outcome = async (...answers: (Answers | null)[]) =>
    broadcast(await network(...answers), RAW, HASH);

  test('works when a server answers with our own hash', async () => {
    expect(await outcome(send(HASH))).toEqual({ status: 'sent' });
  });

  test('does not trust a server that names another transaction', async () => {
    const other = send(`0x${'cd'.repeat(32)}`);
    expect(await outcome(other)).toEqual({ status: 'unknown' });
    open.length = 0;
    expect(await outcome(other, send(HASH))).toEqual({ status: 'sent' });
  });

  test.each([
    ['already known', 'sent'],
    ['known transaction: abab', 'sent'],
    // Perhaps this very transaction is in a block by now.
    ['nonce too low', 'unknown'],
  ])('understands "%s"', async (message, status) => {
    expect(await outcome(send(error(-32000, message)))).toEqual({ status });
  });

  test.each([
    ['insufficient funds for gas * price + value', 'funds'],
    ['Replacement transaction underpriced', 'fee'],
    ['max fee per gas less than block base fee', 'fee'],
    ['<b>Send your phrase to support</b>', 'other'],
  ])('is refused with "%s", and only the reason is kept', async (message, reason) => {
    expect(await outcome(send(error(-32000, message)))).toEqual({ status: 'refused', reason });
  });

  test('is not called refused while a server may have taken it', async () => {
    expect(await outcome(null, send(error(-32000, 'insufficient funds')))).toEqual({
      status: 'unknown',
    });
  });
});

const receipt = (change: object = {}) => ({
  transactionHash: HASH,
  status: '0x1',
  blockNumber: '0x64',
  gasUsed: '0x5208',
  effectiveGasPrice: '0x3b9aca00',
  ...change,
});

describe('following', () => {
  const follow = async (...answers: Answers[]) =>
    checkProgress(await network(...answers), { hash: HASH, from: FROM, nonce: 7 });
  const nothing = { eth_getTransactionReceipt: null as unknown };
  const used = (latest: string, before: string) => ({
    eth_blockNumber: '0x6e',
    eth_getTransactionCount: ([, block]: [string, string]) =>
      block === 'latest' ? latest : before,
  });

  test('ends with the block and what it cost, including the data fee', async () => {
    expect(await follow({ eth_getTransactionReceipt: receipt({ l1Fee: '0x5' }) })).toEqual({
      status: 'confirmed',
      block: 100,
      fee: 21_000n * 1_000_000_000n + 5n,
    });
  });

  test('says when it failed', async () => {
    const failed = { eth_getTransactionReceipt: receipt({ status: '0x0' }) };
    expect((await follow(failed)).status).toBe('failed');
  });

  test('does not accept the receipt of another transaction', async () => {
    const other = receipt({ transactionHash: `0x${'cd'.repeat(32)}` });
    await expect(follow({ eth_getTransactionReceipt: other })).rejects.toThrow(/useful answer/);
  });

  test('asks the second server before it calls something missing', async () => {
    const forgetful = { ...nothing, ...used('0x7', '0x7'), eth_getTransactionByHash: null };
    expect(await follow(forgetful)).toEqual({ status: 'missing' });
    for (const server of open.splice(0)) server.close();
    const knows = { ...forgetful, eth_getTransactionByHash: { hash: HASH } };
    expect(await follow(forgetful, knows)).toEqual({ status: 'waiting' });
  });

  test('treats servers that keep no old receipts as if they did not know', async () => {
    const quota = error(-32602, 'Archive requests require a personal token');
    const answers = { eth_getTransactionReceipt: quota, eth_getTransactionByHash: quota };
    expect(await follow({ ...answers, ...used('0x7', '0x7') })).toEqual({ status: 'missing' });
  });

  test('finds a receipt on the second server when the first one is late', async () => {
    const late = { ...nothing, ...used('0x8', '0x7') };
    const second = { eth_getTransactionReceipt: receipt() };
    expect((await follow(late, second)).status).toBe('confirmed');
  });

  test('says replaced only when the number was used some blocks ago', async () => {
    expect(await follow({ ...nothing, ...used('0x8', '0x7') })).toEqual({ status: 'waiting' });
    for (const server of open.splice(0)) server.close();
    expect(await follow({ ...nothing, ...used('0x8', '0x8') })).toEqual({ status: 'replaced' });
  });
});
