import { describe, expect, test } from 'vitest';

import { loadHintKey, readHint } from '../src/hint.ts';
import { fakeHints } from './fake-hints.ts';

const MESSAGE = 'AAECAwQ=';
const hints = fakeHints();
const key = { ...hints.key, expiresAt: Date.now() + 1e6 };
const read = (attestation: string, message = MESSAGE, now = Date.now()) =>
  readHint(attestation, message, key, now);

describe('a hint about where an app has been seen', () => {
  test('names the website, and whether others have reported it', async () => {
    expect(await read(hints.about(MESSAGE))).toEqual({
      origin: 'https://swap.example',
      isScam: false,
    });
    expect(await read(hints.about(MESSAGE, { isScam: true }))).toMatchObject({ isScam: true });
    const long = hints.about(MESSAGE, { origin: 'https://swap.example/path?x=1' });
    expect(await read(long)).toMatchObject({ origin: 'https://swap.example' });
  });

  test('counts for one message only, and not forever', async () => {
    const hint = hints.about(MESSAGE);
    expect(await read(hint, 'AAECAwU=')).toBeUndefined();
    expect(await read(hint, MESSAGE, Date.now() + 2 * 3_600_000)).toBeUndefined();
    expect(await read(hints.about(MESSAGE, { exp: 'never' }))).toBeUndefined();
  });

  test('has to be from the server that the key belongs to', async () => {
    expect(await read(fakeHints().about(MESSAGE))).toBeUndefined();
    const [header, , signature] = hints.about(MESSAGE).split('.');
    const [, claims] = hints.about(MESSAGE, { origin: 'https://bank.example' }).split('.');
    expect(await read([header, claims, signature].join('.'))).toBeUndefined();
  });

  test.each([
    ['nothing', ''],
    ['two parts', 'a.b'],
    ['no signature', hints.about(MESSAGE).replace(/[^.]+$/, '')],
    ['no algorithm', hints.about(MESSAGE, {}, { alg: 'none' })],
    ['another algorithm', hints.about(MESSAGE, {}, { alg: 'HS256' })],
    ['no website', hints.about(MESSAGE, { origin: undefined })],
    ['a website that is none', hints.about(MESSAGE, { origin: 'swap' })],
  ])('is nothing without a doubt: %s', async (_, attestation) => {
    expect(await read(attestation)).toBeUndefined();
  });
});

describe('the key of that server', () => {
  const answer = (body: unknown) => {
    const asked: { url: string; options: RequestInit | undefined }[] = [];
    const fetch: typeof globalThis.fetch = (url, options) => {
      asked.push({ url: url instanceof Request ? url.url : url.toString(), options });
      return Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body)));
    };
    return { asked, fetch };
  };

  test('is asked for without saying anything about the user', async () => {
    const { asked, fetch } = answer(fakeHints(() => 1_798_700_000_000).answer());
    expect(await loadHintKey('https://verify.example', { fetch })).toEqual({
      x: expect.any(String) as unknown,
      y: expect.any(String) as unknown,
      expiresAt: 1_798_786_400_000,
    });
    expect(asked).toEqual([
      {
        url: 'https://verify.example/v3/public-key',
        options: expect.objectContaining({
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
        }) as unknown,
      },
    ]);
  });

  test.each([
    ['no JSON', '<html>'],
    ['no key', { expiresAt: 1 }],
    ['half a key', { publicKey: { x: 'a' }, expiresAt: 1 }],
    ['no end', { publicKey: { x: 'a', y: 'b' } }],
    ['a whole book', { ...hints.answer(), more: 'x'.repeat(6000) }],
  ])('is refused if the answer has %s', async (_, body) => {
    const { fetch } = answer(body);
    await expect(loadHintKey('https://verify.example', { fetch })).rejects.toMatchObject({
      code: 'app-relay',
    });
  });
});
