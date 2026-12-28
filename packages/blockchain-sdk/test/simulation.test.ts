import type { Transaction } from '@kiwi-wallet/shared-types';
import { afterEach, expect, test } from 'vitest';

import { Connections } from '../src/connections.ts';
import { simulate } from '../src/simulation.ts';
import { type Answers, error, type FakeServer, fakeServer } from './fake-server.ts';

let server: FakeServer;
afterEach(() => {
  server.close();
});

const TRANSACTION: Transaction = {
  type: 'eip1559',
  chainId: 1,
  from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
  to: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
  nonce: 0,
  gas: 60_000n,
  value: 0n,
  data: '0xa9059cbb',
  maxFeePerGas: 1n,
  maxPriorityFeePerGas: 0n,
};
const TRUE = `0x${'1'.padStart(64, '0')}`;

async function simulateWith(answers: Answers) {
  server = await fakeServer({ eth_chainId: '0x1', ...answers });
  const ask = new Connections().to({ name: 'Ethereum', chainId: 1, servers: [server.url] });
  return simulate(ask, TRANSACTION);
}

// The test on a real node covers what a simulation finds. These are for servers that cannot simulate.
test.each<[string, unknown]>([
  ['the token says yes', TRUE],
  ['an old token says nothing', '0x'],
])('without a simulation, a plain call is enough when %s', async (_, answer) => {
  expect(await simulateWith({ eth_call: answer })).toBeNull();
});

test.each<[string, Answers]>([
  ['the token says no', { eth_call: `0x${'0'.repeat(64)}` }],
  ['the contract refuses', { eth_call: error(3, 'execution reverted') }],
  ['the simulation fails', { eth_simulateV1: [{ calls: [{ status: '0x0', logs: [] }] }] }],
])('a transfer is stopped when %s', async (_, answers) => {
  await expect(simulateWith(answers)).rejects.toMatchObject({ code: 'would-fail' });
});

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const word = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;
const movement = (address: string, amount: string) => ({
  address,
  topics: [TRANSFER, word(TRANSACTION.from), word(TRANSACTION.to ?? '')],
  data: `0x${amount.padStart(64, '0')}`,
});
test('events that are no transfers are not taken for one', async () => {
  const token = TRANSACTION.to ?? '';
  const item = { ...movement(token, '5'), topics: [...movement(token, '5').topics, word('0x07')] };
  const other = { ...movement(token, '5'), topics: [word('0x01')] };
  const logs = [item, other, movement(token, '5')];
  const found = await simulateWith({ eth_simulateV1: [{ calls: [{ status: '0x1', logs }] }] });
  expect(found).toEqual([{ token, from: TRANSACTION.from, to: token, amount: 5n }]);
});

test.each<[string, unknown]>([
  ['nothing', null],
  ['no block', []],
  ['no result', [{ calls: [] }]],
  ['no status', [{ calls: [{ logs: [] }] }]],
  ['a broken event', [{ calls: [{ status: '0x1', logs: [{ topics: 'x' }] }] }]],
])('a simulation with %s is not believed', async (_, answer) => {
  await expect(simulateWith({ eth_simulateV1: answer })).rejects.toThrow(/useful answer/);
});
