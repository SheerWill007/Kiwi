import { fileURLToPath } from 'node:url';

import { build } from 'vite';
import { beforeAll, describe, expect, test } from 'vitest';

import { reachableGlobals } from './reachable-globals.ts';

/** Builds wallet-core the way an app would: one file with every dependency inside. */
async function bundle() {
  const result = await build({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: { entry: 'packages/wallet-core/src/index.ts', formats: ['es'] },
    },
  });
  const chunks = [result].flat().flatMap((item) => ('output' in item ? item.output : []));
  const [chunk] = chunks;
  if (chunks.length !== 1 || chunk?.type !== 'chunk') throw new Error('Expected one file.');
  return chunk;
}

describe('wallet-core with all its dependencies', () => {
  let chunk: Awaited<ReturnType<typeof bundle>>;

  beforeAll(async () => {
    chunk = await bundle();
  });

  // If this list grows, find out why before changing it. Code in this file runs next to private keys.
  test('uses only text encoding and cryptography from the platform', () => {
    expect(reachableGlobals(chunk.code)).toEqual([
      'TextDecoder',
      'TextEncoder',
      'crypto',
      'globalThis.crypto',
    ]);
  });

  test('contains only the packages we chose, and one that they need', () => {
    const packages = Object.keys(chunk.modules)
      .map((path) => /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path.replaceAll('\\', '/'))?.[1])
      .filter((name) => name !== undefined);
    expect([...new Set(packages)].sort()).toEqual([
      '@noble/curves',
      '@noble/hashes',
      '@scure/base',
      '@scure/bip32',
      '@scure/bip39',
      'viem',
    ]);
  });
});

describe('the check itself', () => {
  test.each([
    [`fetch('https://example.com');`, ['fetch']],
    [`new WebSocket('wss://example.com');`, ['WebSocket']],
    [`navigator.sendBeacon('/', key);`, ['key', 'navigator']],
    [`globalThis.fetch('/');`, ['globalThis.fetch']],
    [`globalThis['fe' + 'tch']('/');`, ['globalThis']],
    [`const everything = globalThis; everything.fetch('/');`, ['globalThis']],
    [`const { fetch: send } = globalThis; send('/');`, ['globalThis']],
    [`self.fetch('/'); window.fetch('/');`, ['self', 'window']],
    [`eval('1');`, ['eval']],
    [`new Function('return 1')();`, ['Function']],
    [`await import('https://example.com/x.js');`, ['import()']],
    [`import x from 'https://example.com/x.js'; x();`, ['import']],
    [`if (typeof fetch === 'function') fetch('/');`, ['fetch']],
    [`document.cookie = 'x'; localStorage.x = 1;`, ['document', 'localStorage']],
  ])('notices %s', (code, expected) => {
    expect(reachableGlobals(code)).toEqual(expected);
  });

  test('ignores the language itself, local names and questions about globals', () => {
    const code = `
      const fetch = (x) => new Uint8Array(BigInt(x) > 1n ? 1 : Math.max(2, 3));
      export const y = typeof window === 'undefined' ? fetch('1') : Promise.resolve(new Map());
    `;
    expect(reachableGlobals(code)).toEqual([]);
  });

  test('refuses code it cannot read', () => {
    expect(() => reachableGlobals('const = 1')).toThrow('Cannot read this code');
  });
});
