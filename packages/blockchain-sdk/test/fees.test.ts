import { decodeFunctionData, parseAbi, parseTransaction, toFunctionSelector } from 'viem';
import { afterEach, expect, test } from 'vitest';

import { Connections } from '../src/connections.ts';
import { transferFee } from '../src/fees.ts';
import { DEFAULT_SETTINGS, findNetwork } from '../src/settings.ts';
import { type Answers, error, type FakeServer, fakeServer } from './fake-server.ts';

let server: FakeServer;
afterEach(() => {
  server.close();
});

const GWEI = 1_000_000_000n;
const hex = (value: bigint | number) => `0x${value.toString(16)}`;

const HISTORY = {
  // One more than there are blocks: the last one is for the next block.
  baseFeePerGas: [9n, 9n, 9n, 9n, 9n, 10n].map((fee) => hex(fee * GWEI)),
  gasUsedRatio: [0.5, 0, 0, 0.5, 0.5],
  // Two blocks are empty, so they say nothing about what people pay.
  reward: [3n, 0n, 0n, 1n, 2n].map((tip) => [hex(tip * GWEI)]),
};
const BASICS: Answers = {
  eth_chainId: '0xa',
  eth_estimateGas: hex(21_000),
  eth_getBlockByNumber: { baseFeePerGas: hex(9n * GWEI) },
  eth_feeHistory: HISTORY,
  eth_call: '0x',
};

async function feeWith(answers: Answers) {
  server = await fakeServer({ ...BASICS, ...answers });
  const network = { ...findNetwork(DEFAULT_SETTINGS, 10), servers: [server.url] };
  return transferFee(new Connections(), network);
}

test('is the gas times the next base fee and the usual tip', async () => {
  // 21,000 x (10 + 2) gwei
  expect(await feeWith({})).toBe('0.000252');
});

const ORACLE = parseAbi([
  'function getL1Fee(bytes) view returns (uint256)',
  'function getOperatorFee(uint256) view returns (uint256)',
]);

test('includes what Optimism and Base pay to Ethereum, and to their operator', async () => {
  const calls: { to: string; data: `0x${string}` }[] = [];
  const fee = await feeWith({
    eth_call: ([call]: [{ to: string; data: `0x${string}` }]) => {
      calls.push(call);
      const isDataFee = call.data.startsWith(toFunctionSelector('getL1Fee(bytes)'));
      return `0x${(isDataFee ? 5_000_000_000_000n : 700_000_000_000n).toString(16).padStart(64, '0')}`;
    },
  });
  // 0.000252 + 0.000005 + 0.0000007
  expect(fee).toBe('0.0002577');

  const asked = calls.map(({ data }) => decodeFunctionData({ abi: ORACLE, data }));
  const [transaction] = asked.find(({ functionName }) => functionName === 'getL1Fee')?.args ?? [];
  // The contract adds the size of a signature itself, so it wants a transaction without one.
  const parsed = parseTransaction(transaction as `0x02${string}`);
  expect(parsed).toMatchObject({ chainId: 10, gas: 21_000n, type: 'eip1559' });
  expect(parsed).not.toHaveProperty('r');
  const operator = asked.find(({ functionName }) => functionName === 'getOperatorFee');
  expect(operator?.args).toEqual([21_000n]);
  for (const { to } of calls) expect(to).toBe('0x420000000000000000000000000000000000000F');
});

test('works where the contract is older than the fee of the operator', async () => {
  const fee = await feeWith({
    eth_call: ([{ data }]: [{ data: string }]) =>
      data.startsWith(toFunctionSelector('getL1Fee(bytes)'))
        ? hex(5_000_000_000_000n)
        : error(3, 'execution reverted'),
  });
  expect(fee).toBe('0.000257');
});

test('asks for the gas, because it is not 21,000 everywhere', async () => {
  expect(await feeWith({ eth_estimateGas: hex(12_000) })).toBe('0.000144');
});

test('works where the example address has no money', async () => {
  const fee = await feeWith({
    eth_estimateGas: ([{ value }]: [{ value: string }]) =>
      value === '0x0' ? hex(21_000) : error(-32000, 'insufficient funds for transfer'),
  });
  expect(fee).toBe('0.000252');
});

test('is at least what the server suggests, because some networks have a lowest tip', async () => {
  expect(await feeWith({ eth_maxPriorityFeePerGas: hex(GWEI) })).toBe('0.000252');
  server.close();
  expect(await feeWith({ eth_maxPriorityFeePerGas: hex(25n * GWEI) })).toBe('0.000735');
});

test('works on older networks that have a single price', async () => {
  const fee = await feeWith({
    eth_getBlockByNumber: { number: '0x1' },
    eth_gasPrice: hex(5n * GWEI),
  });
  expect(fee).toBe('0.000105');
});

test('works on a network without any activity', async () => {
  const quiet = { baseFeePerGas: ['0x1', '0x1'], gasUsedRatio: [0], reward: [['0x0']] };
  expect(await feeWith({ eth_feeHistory: quiet })).toBe('0.000000000000021');
});

test.each<[string, Answers]>([
  ['no gas', { eth_estimateGas: null }],
  ['a fee that is no number', { eth_call: '0xfee' + 'z' }],
  ['no base fee', { eth_feeHistory: { baseFeePerGas: [], reward: [] } }],
  ['no price at all', { eth_getBlockByNumber: {}, eth_gasPrice: 'free' }],
])('is not guessed when the server gives %s', async (_, answers) => {
  await expect(feeWith(answers)).rejects.toThrow(/No server for Optimism/);
});
