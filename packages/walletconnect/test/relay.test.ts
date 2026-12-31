import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { channelOf, newSecret } from '../src/channel.ts';
import { type Arrived, openRelay, type Relay, type RelayOptions } from '../src/relay.ts';
import { FakeRelay } from './fake-relay.ts';

const ADDRESS = 'wss://relay.example';
const topic = () => channelOf(newSecret()).topic;
const message = (to: string, text = 'sealed') => ({
  topic: to,
  message: text,
  tag: 1108,
  ttl: 300,
});

let server: FakeRelay;
let computer: ReturnType<FakeRelay['computer']>;
let open: Relay[];

beforeEach(() => {
  vi.useFakeTimers({ now: 1_798_700_000_000 });
  server = new FakeRelay();
  computer = server.computer();
  open = [];
});
afterEach(() => {
  for (const relay of open) relay.close();
  vi.useRealTimers();
});

/** Lets everything happen that takes no time. */
const settle = () => vi.advanceTimersByTimeAsync(50);

async function connect(options: Partial<RelayOptions> = {}) {
  const arrived: Arrived[] = [];
  const onEnd = vi.fn();
  const opening = openRelay({
    address: ADDRESS,
    projectId: 'kiwi-test',
    seed: newSecret(),
    WebSocket: computer.WebSocket,
    onMessage: (one) => {
      arrived.push(one);
      return Promise.resolve();
    },
    onEnd,
    ...options,
  });
  opening.catch(() => undefined);
  await settle();
  const relay = await opening;
  open.push(relay);
  return { relay, arrived, onEnd };
}

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    () => 'done',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

describe('the connection to the relay', () => {
  test('says who is calling, and nothing about the user', async () => {
    await connect();
    const [visit] = server.visits;
    expect(visit?.origin).toBe('wss://relay.example');
    expect([...(visit?.searchParams.keys() ?? [])]).toEqual(['auth', 'projectId', 'ua']);
    expect(visit?.searchParams.get('projectId')).toBe('kiwi-test');
  });

  test('passes messages on, one after the other', async () => {
    const [app, wallet] = [await connect(), await connect()];
    const here = topic();
    await Promise.all([wallet.relay.subscribe([here]), settle()]);
    const sending = Promise.all([
      app.relay.publish(message(here, 'one')),
      app.relay.publish(message(here, 'two')),
    ]);
    await settle();
    await sending;
    expect(wallet.arrived.map((one) => one.message)).toEqual(['one', 'two']);
    expect(wallet.arrived[0]).toEqual({ topic: here, message: 'one', attestation: undefined });
    // Nobody gets their own.
    expect(app.arrived).toEqual([]);
  });

  test('waits with the next message until the last one is dealt with', async () => {
    const steps: string[] = [];
    const onMessage = async ({ message: text }: Arrived) => {
      steps.push(`${text} begins`);
      await new Promise((resolve) => setTimeout(resolve, text === 'slow' ? 1000 : 1));
      steps.push(`${text} ends`);
    };
    const [app, wallet] = [await connect(), await connect({ onMessage })];
    const here = topic();
    await Promise.all([wallet.relay.subscribe([here]), settle()]);
    await Promise.all([
      app.relay.publish(message(here, 'slow')),
      app.relay.publish(message(here, 'fast')),
      vi.advanceTimersByTimeAsync(2000),
    ]);
    expect(steps).toEqual(['slow begins', 'slow ends', 'fast begins', 'fast ends']);
  });

  test('sends what the relay needs, and not a field more', async () => {
    const { relay } = await connect();
    const more = { ...message(topic()), key: 'a secret' };
    await Promise.all([relay.publish(more), settle()]);
    const sent = { topic: more.topic, message: 'sealed', tag: 1108, ttl: 300 };
    expect(server.published).toEqual([{ ...sent, attestation: undefined }]);
  });

  test('gets what has come before it was there', async () => {
    const app = await connect();
    const here = topic();
    await Promise.all([app.relay.publish(message(here, 'early')), settle()]);
    const wallet = await connect();
    await Promise.all([wallet.relay.subscribe([here]), settle()]);
    expect(wallet.arrived.map((one) => one.message)).toEqual(['early']);
  });

  test('gets what has come while it was away, if it returns under the same name', async () => {
    const app = await connect();
    const here = topic();
    const seed = newSecret();
    const before = await connect({ seed });
    await Promise.all([before.relay.subscribe([here]), settle()]);
    before.relay.close();
    await Promise.all([app.relay.publish(message(here, 'missed')), settle()]);

    const after = await connect({ seed });
    await Promise.all([after.relay.subscribe([here]), settle()]);
    expect(after.arrived.map((one) => one.message)).toEqual(['missed']);
  });

  test('confirms a message only when it has been dealt with, so that none gets lost', async () => {
    const app = await connect();
    const here = topic();
    const seed = newSecret();
    const failing = await connect({ seed, onMessage: () => Promise.reject(new Error('Locked')) });
    await Promise.all([failing.relay.subscribe([here]), settle()]);
    await Promise.all([app.relay.publish(message(here, 'again')), settle()]);
    failing.relay.close();

    const next = await connect({ seed });
    await Promise.all([next.relay.subscribe([here]), settle()]);
    expect(next.arrived.map((one) => one.message)).toEqual(['again']);
    next.relay.close();
    // It was confirmed this time.
    const last = await connect({ seed });
    await Promise.all([last.relay.subscribe([here]), settle()]);
    expect(last.arrived).toEqual([]);
  });

  test('stops listening', async () => {
    const [app, wallet] = [await connect(), await connect()];
    const here = topic();
    await Promise.all([wallet.relay.subscribe([here]), settle()]);
    expect(server.listeners(here)).toBe(1);
    await Promise.all([wallet.relay.unsubscribe(here), settle()]);
    expect(server.listeners(here)).toBe(0);
    await Promise.all([app.relay.publish(message(here)), settle()]);
    expect(wallet.arrived).toEqual([]);
    // Once more does no harm.
    await wallet.relay.unsubscribe(here);
  });

  test('stays alive, and notices when nobody is there any more', async () => {
    const { relay, onEnd } = await connect();
    await Promise.all([relay.subscribe([topic()]), settle()]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(onEnd).not.toHaveBeenCalled();
    server.isSilent = true;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(server.present).toBe(0);
  });

  test('ends once, whoever ends it', async () => {
    const broken = await connect();
    const asking = outcome(broken.relay.publish(message(topic())));
    computer.drop();
    await settle();
    expect(await asking).toBe('app-relay');
    expect(broken.onEnd).toHaveBeenCalledTimes(1);
    expect(await outcome(broken.relay.publish(message(topic())))).toBe('app-relay');

    const closed = await connect();
    closed.relay.close();
    await settle();
    expect(closed.onEnd).not.toHaveBeenCalled();
    expect(await outcome(closed.relay.subscribe([topic()]))).toBe('app-relay');
  });

  test('is refused with the wrong project ID, or if nobody answers', async () => {
    server.isClosed = true;
    const onEnd = vi.fn();
    expect(await outcome(connect({ onEnd }))).toBe('app-relay');
    class Endless {
      close = vi.fn();
    }
    const waiting = outcome(connect({ onEnd, WebSocket: Endless as unknown as typeof WebSocket }));
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await waiting).toBe('app-relay');
    // There was no connection that could have ended.
    expect(onEnd).not.toHaveBeenCalled();
  });

  test('does not wait forever for an answer', async () => {
    const { relay } = await connect();
    server.isSilent = true;
    const asking = outcome(relay.publish(message(topic())));
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await asking).toBe('app-relay');
  });
});

describe('a relay that says something strange', () => {
  /** A connection on which the test decides what comes in. */
  async function raw() {
    const sockets: Raw[] = [];
    const sent: { id: number; method?: string; result?: unknown }[] = [];
    class Raw {
      readonly OPEN = 1;
      readonly readyState = 1;
      onopen?: () => void;
      onmessage?: (event: { data: unknown }) => void;
      constructor() {
        sockets.push(this);
        setTimeout(() => this.onopen?.(), 0);
      }
      send(text: string) {
        sent.push(JSON.parse(text) as (typeof sent)[number]);
      }
      close = vi.fn();
    }
    const line = await connect({ WebSocket: Raw as unknown as typeof WebSocket });
    const receive = async (data: unknown) => {
      sockets[0]?.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) });
      await settle();
    };
    return { ...line, sent, receive };
  }
  const passOn = (data: unknown) => ({ id: 5, method: 'irn_subscription', params: { data } });

  test('is ignored', async () => {
    const { arrived, sent, receive } = await raw();
    for (const data of [
      'no JSON',
      '[]',
      'null',
      '{}',
      { id: 5 },
      { id: 'x', result: true },
      passOn(undefined),
      passOn({ topic: 5, message: 'x' }),
      passOn({ topic: 'x' }),
      { id: 5, method: 'irn_other', params: { data: { topic: 'x', message: 'y' } } },
      `{"id":5,"method":"irn_subscription","params":{"data":{"topic":"x","message":"${'y'.repeat(1_000_001)}"}}}`,
    ]) {
      await receive(data);
    }
    expect(arrived).toEqual([]);
    expect(sent).toEqual([]);
    await receive(passOn({ topic: 'x', message: 'y', attestation: 5 }));
    expect(arrived).toEqual([{ topic: 'x', message: 'y', attestation: undefined }]);
    expect(sent).toEqual([{ id: 5, jsonrpc: '2.0', result: true }]);
  });

  test.each<[string, (relay: Relay) => Promise<void>, unknown]>([
    ['an error', (relay) => relay.publish(message(topic())), { error: { code: -32000 } }],
    ['no', (relay) => relay.publish(message(topic())), { result: false }],
    ['neither yes nor no', (relay) => relay.publish(message(topic())), { result: null }],
    ['no names', (relay) => relay.subscribe([topic()]), { result: true }],
    ['too few names', (relay) => relay.subscribe([topic(), topic()]), { result: [topic()] }],
    ['odd names', (relay) => relay.subscribe([topic()]), { result: ['x'] }],
  ])('is no success: %s', async (_, act, reply) => {
    const { relay, sent, receive } = await raw();
    const acting = outcome(act(relay));
    await settle();
    await receive({ id: sent[0]?.id, jsonrpc: '2.0', ...(reply as object) });
    expect(await acting).toBe('app-relay');
  });

  test('never gets the same number twice, also within the same moment', async () => {
    const { relay, sent } = await raw();
    for (let count = 0; count < 5; count++) void outcome(relay.publish(message(topic())));
    await settle();
    const ids = sent.map(({ id }) => id);
    expect(new Set(ids).size).toBe(5);
    expect(ids).toEqual([...ids].sort());
    // The real relay refuses numbers that are much shorter.
    for (const id of ids) expect(String(id)).toMatch(/^\d{16}$/);
  });
});
