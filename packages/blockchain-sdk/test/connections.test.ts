import type { ServerResponse } from 'node:http';

import { afterEach, describe, expect, test } from 'vitest';

import { Connections } from '../src/connections.ts';
import { Reverted } from '../src/errors.ts';
import { readNumber } from '../src/read.ts';
import { type Answers, error, type FakeServer, fakeServer } from './fake-server.ts';

const CHAIN = 100;
const GOOD = { eth_chainId: '0x64', eth_blockNumber: '0x10' };

const open: FakeServer[] = [];
async function start(...settings: Parameters<typeof fakeServer>) {
  const server = await fakeServer(...settings);
  open.push(server);
  return server;
}
afterEach(() => {
  for (const server of open.splice(0)) server.close();
});

const clock = { now: 0 };
// A full second, so that a busy computer does not make a working server look silent.
const connect = () => new Connections({ now: () => clock.now, timeout: 1000 });
const network = (...servers: FakeServer[]) => ({
  name: 'Gnosis',
  chainId: CHAIN,
  servers: servers.map(({ url }) => url),
});
const askBlock = (connections: Connections, ...servers: FakeServer[]) =>
  connections.ask(network(...servers), 'eth_blockNumber', [], readNumber);
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (problem: unknown) => (problem as { code?: string }).code ?? String(problem),
  );

describe('asking', () => {
  test('uses the first server, and tells the second one nothing', async () => {
    const [first, second] = [await start(GOOD), await start(GOOD)];
    expect(await askBlock(connect(), first, second)).toBe(16);
    expect(second.requests).toEqual([]);
  });

  test('sends exactly the question, and nothing about the user', async () => {
    const server = await start(GOOD);
    await askBlock(connect(), server);
    expect(server.bodies.at(-1)).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_blockNumber',
      params: [],
    });
    for (const name of ['cookie', 'authorization', 'referer']) {
      expect(server.headers.at(-1)).not.toHaveProperty(name);
    }
  });

  test('checks the network first, once a minute', async () => {
    const server = await start(GOOD);
    const connections = connect();
    await askBlock(connections, server);
    await askBlock(connections, server);
    expect(server.requests).toEqual(['eth_chainId', 'eth_blockNumber', 'eth_blockNumber']);
    clock.now += 60_000;
    server.answers.set('eth_chainId', '0x1');
    expect(await codeOf(askBlock(connections, server))).toBe('server-chain');
  });
});

describe('a server on another network', () => {
  test('never gets the question', async () => {
    const [wrong, right] = [await start({ ...GOOD, eth_chainId: '0x1' }), await start(GOOD)];
    expect(await askBlock(connect(), wrong, right)).toBe(16);
    expect(wrong.requests).toEqual(['eth_chainId']);
  });

  test('is refused even if there is no other', async () => {
    const wrong = await start({ ...GOOD, eth_chainId: '0x1' });
    expect(await codeOf(askBlock(connect(), wrong))).toBe('server-chain');
    expect(wrong.requests).toEqual(['eth_chainId']);
  });
});

const text = (body: string, status = 200) => ({
  instead: (response: ServerResponse) => void response.writeHead(status).end(body),
});
const endless = (response: ServerResponse) => {
  const more = () => {
    while (!response.destroyed && response.write('x'.repeat(100_000)));
  };
  response.on('drain', more);
  more();
};

describe('a server with a problem', () => {
  const answer = (body: object) => text(JSON.stringify(body));

  test.each<[string, Parameters<typeof fakeServer>]>([
    ['is silent', [{}, { instead: () => undefined }]],
    ['hangs up', [{}, { instead: (response) => response.destroy() }]],
    ['wants fewer requests', [{}, text('{}', 429)]],
    ['shows a web page', [{}, text('<!doctype html>')]],
    ['says nothing', [{}, text('')]],
    ['never stops talking', [{}, { instead: endless }]],
    ['answers another question', [{}, answer({ jsonrpc: '2.0', id: 2, result: '0x64' })]],
    ['speaks another language', [{}, answer({ jsonrpc: '1.0', id: 1, result: '0x64' })]],
    ['forgets the answer', [{}, answer({ jsonrpc: '2.0', id: 1 })]],
    ['answers null', [{}, text('null')]],
    ['has no chain ID', [{ ...GOOD, eth_chainId: '0x0' }]],
    ['has a chain ID that is no number', [{ ...GOOD, eth_chainId: 100 }]],
    ['has a chain ID that is too large', [{ ...GOOD, eth_chainId: `0x${'f'.repeat(16)}` }]],
    ['gives a block that is no number', [{ ...GOOD, eth_blockNumber: 'latest' }]],
    ['does not know the method', [{ eth_chainId: '0x64' }]],
    ['refuses the method', [{ ...GOOD, eth_blockNumber: error(-32602, 'please pay first') }]],
  ])('that %s is replaced by the next one', async (_, settings) => {
    const [bad, good] = [await start(...settings), await start(GOOD)];
    expect(await askBlock(connect(), bad, good)).toBe(16);
    expect(await codeOf(askBlock(connect(), bad))).toBe('no-server');
  });

  test('that sends Kiwi to another address is not followed', async () => {
    const [other, good] = [await start(GOOD), await start(GOOD)];
    const moved = await start(
      {},
      { instead: (response) => void response.writeHead(307, { location: other.url }).end() },
    );
    expect(await askBlock(connect(), moved, good)).toBe(16);
    expect(other.requests).toEqual([]);
  });

  test('rests for half a minute, and is then asked first again', async () => {
    const [first, second] = [await start({ ...GOOD }), await start(GOOD)];
    const connections = connect();
    first.answers.set('eth_blockNumber', 'nonsense');
    await askBlock(connections, first, second);
    first.answers.set('eth_blockNumber', '0x11');
    clock.now += 29_999;
    expect(await askBlock(connections, first, second)).toBe(16);
    clock.now += 1;
    expect(await askBlock(connections, first, second)).toBe(17);
  });

  test('is asked anyway if all others are resting too', async () => {
    const server = await start({ ...GOOD, eth_blockNumber: 'nonsense' });
    const connections = connect();
    expect(await codeOf(askBlock(connections, server))).toBe('no-server');
    server.answers.set('eth_blockNumber', '0x11');
    expect(await askBlock(connections, server)).toBe(17);
  });

  test('that refuses one request does not have to rest', async () => {
    const answers: Answers = { ...GOOD, eth_gasPrice: error(-32601, 'the method does not exist') };
    const [first, second] = [await start(answers), await start({ ...GOOD, eth_gasPrice: '0x5' })];
    const connections = connect();
    const both = network(first, second);
    expect(await connections.ask(both, 'eth_gasPrice', [], readNumber)).toBe(5);
    second.requests.length = 0;
    await askBlock(connections, first, second);
    expect(second.requests).toEqual([]);
  });
});

test.each([
  [3, 'anything at all'],
  [-32000, 'execution reverted: too late'],
  // The same from other programs for servers.
  [-32000, 'invalid opcode: INVALID'],
  [-32015, 'VM execution error'],
  [-32603, 'EVM error InvalidFEOpcode'],
  [-32000, 'gas required exceeds allowance (50000000)'],
])('when a contract says no, no other server is asked: %d, %s', async (code, message) => {
  const answers = { ...GOOD, eth_call: error(code, message) };
  const [first, second] = [await start(answers), await start(GOOD)];
  const call = connect().ask(network(first, second), 'eth_call', [], String);
  await expect(call).rejects.toBeInstanceOf(Reverted);
  expect(second.requests).toEqual([]);
});

describe('identifying a server that the user typed', () => {
  test('finds its network', async () => {
    expect(await connect().identify((await start(GOOD)).url)).toBe(100);
  });

  test('says what is wrong in words that help', async () => {
    const messageOf = (address: string) =>
      connect()
        .identify(address)
        .then(String, (problem: unknown) => (problem as Error).message);
    expect(await messageOf('http://node.example')).toMatch(/starts with https/);
    const page = await start({}, { instead: (response) => void response.end('<!doctype html>') });
    expect(await messageOf(page.url)).toMatch(/not answer like a blockchain server/);
    const closed = await start({}, { instead: () => undefined });
    expect(await messageOf(closed.url)).toMatch(/accept requests from browsers/);
    for (const paid of [
      await start({ eth_chainId: error(-32000, 'Unauthorized') }),
      await start({}, text('<h1>Unauthorized</h1>', 401)),
    ]) {
      expect(await messageOf(paid.url)).toMatch(/need a key/);
    }
  });
});

test('a report says how a server is doing', async () => {
  const reportOf = async (...settings: Parameters<typeof fakeServer>) =>
    connect().inspect((await start(...settings)).url, CHAIN);
  expect(await reportOf(GOOD)).toEqual({ status: 'works', block: 16 });
  expect(await reportOf({ ...GOOD, eth_chainId: '0x1' })).toEqual({ status: 'chain', chainId: 1 });
  expect(await reportOf({}, { instead: () => undefined })).toEqual({ status: 'silent' });
  expect(await reportOf({ ...GOOD, eth_blockNumber: 'soon' })).toEqual({ status: 'nonsense' });
  // Stopped by its size. Waiting until the time is up would fill the memory, and would say "silent". A slow computer
  // needs more than a second to get that far.
  const { url } = await start({}, { instead: endless });
  const patient = new Connections({ timeout: 10_000 });
  expect(await patient.inspect(url, CHAIN)).toEqual({ status: 'nonsense' });
  expect(await reportOf({}, text('{}', 429))).toEqual({ status: 'limit' });
  const tooMany = error(-32005, 'Rate limit exceeded');
  expect(await reportOf({ eth_chainId: tooMany })).toEqual({ status: 'limit' });
  expect(await reportOf({ eth_chainId: error(1, 'no') })).toEqual({ status: 'refused' });
});
