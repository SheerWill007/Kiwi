// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { forgetPictures, loadPicture } from '../src/app/pictures.ts';

const CARDS = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const nft = (id: number) => ({ contract: CARDS, id: String(id) }) as const;

/** What the service worker was asked, and how to answer it. */
let asked: { id: string; isLarge: boolean; answer: (picture: string | null) => void }[] = [];
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  asked = [];
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage: ({ fields }: { fields: { id: string; isLarge: boolean } }) =>
        new Promise((resolve) => {
          const { id, isLarge } = fields;
          asked.push({
            id,
            isLarge,
            answer: (picture) => {
              resolve(
                picture === 'broken'
                  ? { ok: false, code: 'services-offline', message: 'No.' }
                  : { ok: true, answer: picture },
              );
            },
          });
        }),
    },
  });
});
afterEach(async () => {
  // Each answer lets another one in.
  for (const { answer } of asked) {
    answer(null);
    await settle();
  }
  forgetPictures();
  vi.unstubAllGlobals();
});

test('a picture comes once, as it is, and never as anything but a JPEG', async () => {
  const picture = loadPicture('1 me', nft(7), false);
  expect(loadPicture('1 me', nft(7), false)).toBe(picture);
  asked[0]?.answer(btoa('\xff\xd8\xff<svg onload=alert(1)>'));
  const file = await picture;
  expect(file?.type).toBe('image/jpeg');
  const bytes = Buffer.from((await file?.arrayBuffer()) ?? new ArrayBuffer());
  expect(bytes.toString('latin1')).toBe('\xff\xd8\xff<svg onload=alert(1)>');
  // Another size, another account and another network are other questions.
  void loadPicture('1 me', nft(7), true);
  void loadPicture('1 you', nft(7), false);
  void loadPicture('137 me', nft(7), false);
  await settle();
  expect(asked.map(({ isLarge }) => isLarge)).toEqual([false, true, false, false]);
});

test('no more than six are asked for at once, and then the latest first', async () => {
  const pictures = Array.from({ length: 9 }, (_, id) => loadPicture('1 me', nft(id), false));
  await settle();
  expect(asked.map(({ id }) => id)).toEqual(['0', '1', '2', '3', '4', '5']);
  asked[3]?.answer(null);
  await settle();
  asked[0]?.answer('broken');
  await settle();
  expect(asked.map(({ id }) => id).slice(6)).toEqual(['8', '7']);
  expect(await pictures[3]).toBeNull();
  await expect(pictures[0]).rejects.toThrow('No.');
});

test('one that did not come gets another chance, and one that does not exist gets none', async () => {
  const failed = loadPicture('1 me', nft(1), false);
  const missing = loadPicture('1 me', nft(2), false);
  asked[0]?.answer('broken');
  asked[1]?.answer(null);
  await expect(failed).rejects.toThrow();
  expect(await missing).toBeNull();
  void loadPicture('1 me', nft(1), false);
  void loadPicture('1 me', nft(2), false);
  await settle();
  expect(asked.map(({ id }) => id)).toEqual(['1', '2', '1']);
});

test('nothing stays once the wallet is locked, and not everything before that', async () => {
  const first = loadPicture('1 me', nft(0), false);
  asked[0]?.answer(null);
  await first;
  forgetPictures();
  expect(loadPicture('1 me', nft(0), false)).not.toBe(first);

  const kept = loadPicture('1 me', nft(1), false);
  for (let id = 2; id <= 301; id++) void loadPicture('1 me', nft(id), false);
  expect(loadPicture('1 me', nft(301), false)).toBe(loadPicture('1 me', nft(301), false));
  expect(loadPicture('1 me', nft(1), false)).not.toBe(kept);
});
