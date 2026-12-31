// @vitest-environment node
import type { News } from '@kiwi-wallet/blockchain-sdk';
import { beforeEach, expect, test, vi } from 'vitest';

import { followNews } from '../src/background/news.ts';
import type { NewsSource } from '../src/background/services.ts';

const calls = { keepWatch: vi.fn(), refreshPages: vi.fn(), notify: vi.fn() };
/** Open connections, by key. */
let open: Map<string, { tell: (news: News) => void; hangUp: () => void }>;
let wanted: string | null;

const source = (): Promise<NewsSource | null> => {
  const key = wanted;
  if (key === null) return Promise.resolve(null);
  return Promise.resolve({
    key,
    listen: (tell, onEnd) => {
      const end = () => {
        if (open.delete(key)) onEnd();
      };
      open.set(key, { tell, hangUp: end });
      return end;
    },
  });
};

let check: () => Promise<void>;
beforeEach(() => {
  vi.clearAllMocks();
  open = new Map();
  wanted = 'first';
  check = followNews({ source, ...calls });
});

test('there is one connection, for as long as it is the right one', async () => {
  await Promise.all([check(), check()]);
  await check();
  expect([...open.keys()]).toEqual(['first']);
  wanted = 'second';
  await check();
  expect([...open.keys()]).toEqual(['second']);
  expect(calls.keepWatch).toHaveBeenLastCalledWith(true);
  // The wallet is locked.
  wanted = null;
  await check();
  expect(open.size).toBe(0);
  expect(calls.keepWatch).toHaveBeenLastCalledWith(false);
});

test('an answer that comes too late changes nothing', async () => {
  // The first question takes so long that the wallet is locked in the meantime.
  let answer: (source: NewsSource | null) => void = () => undefined;
  const slow = new Promise<NewsSource | null>((resolve) => (answer = resolve));
  const sources = [slow, Promise.resolve(null)];
  check = followNews({ source: () => sources.shift() ?? source(), ...calls });
  const first = check();
  await check();
  answer(await source());
  await first;
  expect(open.size).toBe(0);
  expect(calls.keepWatch).toHaveBeenLastCalledWith(false);
});

test('pages load again, and the user is told only what they want to hear', async () => {
  await check();
  open.get('first')?.tell({ kind: 'ready' });
  open.get('first')?.tell({ kind: 'transfers', chainId: 1, notify: false });
  expect(calls.refreshPages).toHaveBeenCalledTimes(2);
  expect(calls.notify).not.toHaveBeenCalled();
  open.get('first')?.tell({ kind: 'approvals', chainId: 1, notify: true });
  expect(calls.notify).toHaveBeenCalledExactlyOnceWith('approvals');
});

test('a lost connection comes back with the next look at it', async () => {
  await check();
  open.get('first')?.hangUp();
  expect(calls.keepWatch).toHaveBeenLastCalledWith(true);
  await check();
  expect([...open.keys()]).toEqual(['first']);
});
