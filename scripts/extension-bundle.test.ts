import { fileURLToPath } from 'node:url';

import { build } from 'vite';
import { beforeAll, expect, test, vi } from 'vitest';

import { reachableGlobals } from './reachable-globals.ts';

interface Chunk {
  readonly fileName: string;
  readonly code: string;
  readonly imports: readonly string[];
  readonly modules: Readonly<Record<string, unknown>>;
}

let chunks: Chunk[];
/** The scripts that run inside web pages, by name. */
const pageScripts = new Map<string, string>();

beforeAll(async () => {
  const root = fileURLToPath(new URL('../apps/extension', import.meta.url));
  const result = await build({ root, logLevel: 'silent', build: { write: false, minify: false } });
  const files = [result].flat().flatMap((item) => ('output' in item ? item.output : []));
  chunks = files.filter((item) => item.type === 'chunk');
  for (const file of files) {
    const isScript = file.type === 'asset' && file.fileName.endsWith('.js');
    if (isScript) pageScripts.set(file.fileName, String(file.source));
  }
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
const USES_THE_NETWORK = /\/packages\/(?:blockchain-sdk|walletconnect)\//;

test('the pages contain no code that can open the vault or reach a server', () => {
  const pages = withImports((name) => name !== 'background.js');
  expect(modulesOf(pages).some((path) => path.includes('/apps/extension/src/app/'))).toBe(true);
  expect(modulesOf(pages).filter((path) => HANDLES_KEYS.test(path))).toEqual([]);
  expect(modulesOf(pages).filter((path) => USES_THE_NETWORK.test(path))).toEqual([]);
});

test.each([
  [
    'provider.js',
    // It lives in the world of the page, and hands the page a line to the other script.
    ['CustomEvent', 'MessageChannel', 'crypto', 'reportError', 'window'],
  ],
  [
    'relay.js',
    // Only this one can talk to the service worker, and it knows nothing but messages.
    ['chrome', 'crypto', 'document', 'navigator', 'window'],
  ],
])('%s runs inside every website, and can do no more than it has to', (name, globals) => {
  const code = pageScripts.get(name) ?? '';
  expect(reachableGlobals(code)).toEqual(globals);
  // One file without imports, or Chrome would not run it. Small, because every page loads it.
  expect(code).not.toMatch(/\bimport\b|\brequire\b/);
  expect(code.length).toBeGreaterThan(1000);
  expect(code.length).toBeLessThan(12_000);
  expect([...code.matchAll(/chrome\.[a-z.]+/gi)].map(([use]) => use).sort()).toEqual(
    name === 'relay.js'
      ? ['chrome.runtime.onMessage.addListener', 'chrome.runtime.sendMessage']
      : [],
  );
});

test('nothing else runs inside websites', () => {
  expect([...pageScripts.keys()].sort()).toEqual(['provider.js', 'relay.js']);
});

test('the service worker opens the vault, and reaches servers in three places only', () => {
  const worker = withImports((name) => name === 'background.js');
  expect(modulesOf(worker).some((path) => HANDLES_KEYS.test(path))).toBe(true);
  // `fetch` and `WebSocket` are the ways out. Only blockchain-sdk/src/request.ts uses them, and relay.ts and hint.ts in
  // walletconnect. Any other name here is a surprise worth looking into.
  const reached = worker.flatMap(({ code }) => reachableGlobals(code));
  expect([...new Set(reached)].filter((name) => name !== 'import').sort()).toEqual([
    'AbortSignal',
    'TextDecoder',
    'TextEncoder',
    'URL',
    'URLSearchParams',
    // Text to bytes, for what a contract says about its NFTs, and back, to hand a picture to a page.
    'atob',
    'btoa',
    'chrome',
    'clearInterval',
    'clearTimeout',
    'crypto',
    'globalThis.WebSocket',
    'globalThis.crypto',
    'globalThis.fetch',
    // What this browser is called, for the lists of the user's other devices.
    'navigator',
    'setInterval',
    'setTimeout',
  ]);
});

test('the service worker has nothing of WalletConnect’s own code, whose licence Kiwi does not accept', () => {
  const worker = modulesOf(withImports((name) => name === 'background.js'));
  expect(worker.some((path) => path.includes('/packages/walletconnect/'))).toBe(true);
  expect(worker.filter((path) => /\/node_modules\/@(?:walletconnect|reown)\//.test(path))).toEqual(
    [],
  );
});

/** Builds the service worker with these settings, and returns its code. */
async function buildWith(settings: Record<string, string>): Promise<string> {
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  try {
    const root = fileURLToPath(new URL('../apps/extension', import.meta.url));
    const result = await build({
      root,
      logLevel: 'silent',
      build: { write: false, minify: false },
    });
    const files = [result].flat().flatMap((item) => ('output' in item ? item.output : []));
    const worker = files.find((file) => file.type === 'chunk' && file.fileName === 'background.js');
    return worker?.type === 'chunk' ? worker.code : '';
  } finally {
    vi.unstubAllEnvs();
  }
}

const ID = '0123456789abcdef0123456789abcdef';

test('a finished extension talks to the real servers of WalletConnect, and nobody else', async () => {
  const code = await buildWith({ KIWI_WALLETCONNECT_PROJECT_ID: ID });
  expect(code).toContain(ID);
  expect(code).toContain('wss://relay.walletconnect.org');
  expect(code).toContain('https://verify.walletconnect.org');
  expect(code).not.toMatch(/ws:\/\/127\.0\.0\.1/);
});

test.each<[string, Record<string, string>]>([
  ['an ID that is none', { KIWI_WALLETCONNECT_PROJECT_ID: 'my project' }],
  [
    'a server that is not on this computer',
    { KIWI_WALLETCONNECT_PROJECT_ID: ID, KIWI_WALLETCONNECT_STAND_IN: 'evil.example:443' },
  ],
])('it is not built at all with %s', async (_, settings) => {
  await expect(buildWith(settings)).rejects.toThrow(/KIWI_WALLETCONNECT_/);
});
