import { expect, test } from 'vitest';

import { Connections } from '../src/connections.ts';
import { Reverted } from '../src/errors.ts';
import { isRead, readFor } from '../src/reads.ts';
import { error, fakeServer } from './fake-server.ts';

const askServer = async (answers: Record<string, unknown>) => {
  const { url } = await fakeServer({ eth_chainId: '0x1', ...answers });
  return new Connections().to({ name: 'Test chain', chainId: 1, servers: [url] });
};

test('answers for websites arrive as they are', async () => {
  const receipt = { status: '0x1', logs: [], extra: { deep: [1, 'two', null] } };
  const ask = await askServer({
    eth_getTransactionReceipt: receipt,
    eth_getBlockByHash: () => null,
  });
  expect(await readFor(ask, 'eth_getTransactionReceipt', ['0x1'])).toEqual(receipt);
  // Not known yet, which is an answer like any other.
  expect(await readFor(ask, 'eth_getBlockByHash', ['0x1', false])).toBeNull();
});

test('the reason of a contract arrives as well, because websites explain it', async () => {
  const ask = await askServer({ eth_call: error(3, 'execution reverted: Too little received') });
  await expect(readFor(ask, 'eth_call', [])).rejects.toEqual(
    expect.objectContaining({ said: 'execution reverted: Too little received' }),
  );
  await expect(readFor(ask, 'eth_call', [])).rejects.toBeInstanceOf(Reverted);
});

test.each([
  'eth_sendRawTransaction',
  'eth_sendTransaction',
  'eth_sign',
  'eth_accounts',
  'eth_newFilter',
  'eth_subscribe',
  'personal_sign',
  'debug_traceCall',
  'admin_addPeer',
  'evm_mine',
  'constructor',
])('websites cannot use %s this way', async (method) => {
  expect(isRead(method)).toBe(false);
  const ask = await askServer({ [method]: true });
  expect(() => readFor(ask, method, [])).toThrow();
});
