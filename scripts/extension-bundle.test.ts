import { fileURLToPath } from 'node:url';

import { build } from 'vite';
import { beforeAll, expect, test } from 'vitest';

import { reachableGlobals } from './reachable-globals.ts';

interface Chunk {
  readonly fileName: string;
  readonly code: string;
  readonly imports: readonly string[];
  readonly modules: Readonly<Record<string, unknown>>;
}

let chunks: Chunk[];

beforeAll(async () => {
  const root = fileURLToPath(new URL('../apps/extension', import.meta.url));
  const result = await build({ root, logLevel: 'silent', build: { write: false, minify: false } });
  chunks = [result]
    .flat()
    .flatMap((item) => ('output' in item ? item.output : []))
    .filter((item) => item.type === 'chunk');
});

/** A file of the extension together with everything it imports. */
function withImports(name: (fileName: string) => boolean): Chunk[] {
  const found = new Set<Chunk>();
  const add = (chunk: Chunk | undefined) => {
    if (!chunk || found.has(chunk)) return;
    found.add(chunk);
    for (const fileName of chunk.imports) add(chunks.find((other) => other.fileName === fileName));
  };
  for (const chunk of chunks) if (name(chunk.fileName)) add(chunk);
  return [...found];
}

const modulesOf = (files: Chunk[]) =>
  files.flatMap(({ modules }) => Object.keys(modules)).map((path) => path.replaceAll('\\', '/'));

const HANDLES_KEYS = /\/packages\/wallet-core\/|\/node_modules\/(?:@noble|@scure|viem)\//;

test('the pages contain no code that can open the vault', () => {
  const pages = withImports((name) => name !== 'background.js');
  expect(modulesOf(pages).some((path) => path.includes('/apps/extension/src/app/'))).toBe(true);
  expect(modulesOf(pages).filter((path) => HANDLES_KEYS.test(path))).toEqual([]);
});

test('the service worker opens the vault, and cannot reach the network', () => {
  const worker = withImports((name) => name === 'background.js');
  expect(modulesOf(worker).some((path) => HANDLES_KEYS.test(path))).toBe(true);
  // Phase 4 adds RPC connections. Until then, any other name here is a surprise worth looking into.
  const reached = worker.flatMap(({ code }) => reachableGlobals(code));
  expect([...new Set(reached)].filter((name) => name !== 'import').sort()).toEqual([
    'TextDecoder',
    'TextEncoder',
    'URL',
    'chrome',
    'crypto',
    'globalThis.crypto',
  ]);
});
