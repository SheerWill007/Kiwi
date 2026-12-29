import { fileURLToPath } from 'node:url';

import { build } from 'vite';
import { beforeAll, expect, test } from 'vitest';

import { reachableGlobals } from './reachable-globals.ts';

let modules: string[];
let code: string[];

beforeAll(async () => {
  const root = fileURLToPath(new URL('../apps/web', import.meta.url));
  const result = await build({ root, logLevel: 'silent', build: { write: false, minify: false } });
  const chunks = [result]
    .flat()
    .flatMap((item) => ('output' in item ? item.output : []))
    .filter((item) => item.type === 'chunk');
  code = chunks.map((chunk) => chunk.code);
  modules = chunks
    .flatMap((chunk) => Object.entries(chunk.modules))
    // Files of which nothing is left are listed as well.
    .filter(([, { renderedLength }]) => renderedLength > 0)
    .map(([path]) => path.replaceAll('\\', '/'));
});

test('the web app contains no code that could hold or use a key', () => {
  expect(modules.some((path) => path.includes('/apps/web/src/'))).toBe(true);
  const suspicious = /\/packages\/wallet-core\/|\/node_modules\/@scure\/|secp256k1|argon2/;
  expect(modules.filter((path) => suspicious.test(path))).toEqual([]);
});

test('the web app cannot reach a server, and asks only through the extension', () => {
  const ways = /fetch|XMLHttpRequest|WebSocket|WebTransport|EventSource|sendBeacon|importScripts/;
  expect(code.flatMap(reachableGlobals).filter((name) => ways.test(name))).toEqual([]);
  // The parts of blockchain-sdk that talk to servers are not even there.
  expect(
    modules.filter((path) =>
      /\/blockchain-sdk\/src\/(connections|request|services)\.ts/.test(path),
    ),
  ).toEqual([]);
});
