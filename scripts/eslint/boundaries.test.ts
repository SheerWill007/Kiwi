import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import ts from 'typescript';
import tseslint from 'typescript-eslint';
import { describe, expect, test } from 'vitest';

import { BLOCKCHAIN_SDK_IMPORTS, WALLET_CORE_IMPORTS } from './boundaries.js';

const root = fileURLToPath(new URL('../../', import.meta.url));

// The project's real config, minus the rules that need type information. Those cannot run on code
// that exists only in this test, and no boundary rule uses types.
const eslint = new ESLint({ cwd: root, overrideConfig: [tseslint.configs.disableTypeChecked] });

async function brokenRules(
  file: string,
  code: string,
  linter = eslint,
): Promise<(string | null)[]> {
  const [result] = await linter.lintText(code, { filePath: join(root, file) });
  if (!result) throw new Error(`${file} was not linted`);
  return result.messages.filter(({ severity }) => severity === 2).map(({ ruleId }) => ruleId);
}

const WALLET_CORE = 'packages/wallet-core/src/probe.ts';

describe('wallet-core', () => {
  test('accepts plain code, its own files and the approved list', async () => {
    const code = `
      import type { HealthResponse } from '@kiwi-wallet/shared-types';
      import { other } from './nested/other.ts';
      export const size = (value: HealthResponse) => new Uint8Array(other(value));
    `;
    expect(await brokenRules(WALLET_CORE, code)).toEqual([]);
  });

  test.each([
    ['the networking package', `import '@kiwi-wallet/blockchain-sdk';`],
    ['a package that is not approved', `import { http } from 'viem';`],
    ['a path inside an approved package', `import '@kiwi-wallet/shared-types/other';`],
    ['a Node module', `import 'node:https';`],
    ['a remote module', `import 'https://example.com/x.js';`],
    ['a type-only import', `import type { Transport } from 'viem';`],
    ['a re-export', `export { http } from 'viem';`],
    ['a star re-export', `export * from 'viem';`],
    ['a dynamic import', `export const load = () => import('viem');`],
    ['an import type', `export type T = import('viem').Transport;`],
    ['an import assignment', `import viem = require('viem'); export { viem };`],
    ['another package by path', `import '../../blockchain-sdk/src/index.ts';`],
    ['its own tests', `import '../test/helper.ts';`],
    ['a name built at run time', `export const load = (name: string) => import(name);`],
    ['a template string', 'export const load = (x: string) => import(`./${x}.ts`);'],
  ])('refuses to import %s', async (_, code) => {
    expect(await brokenRules(WALLET_CORE, code)).toContain('kiwi/wallet-core-imports');
  });

  test.each([
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'WebTransport',
    'RTCPeerConnection',
    'navigator',
    'Image',
    'Worker',
    'importScripts',
    'document',
    'window',
    'self',
    'globalThis',
    'localStorage',
    'indexedDB',
    'chrome',
    'process',
    'console',
    'WebAssembly',
  ])('refuses the global %s', async (name) => {
    expect(await brokenRules(WALLET_CORE, `export const x = ${name};`)).toContain('no-undef');
  });

  test.each(['fetch', 'WebSocket', 'Worker', 'WebAssembly'])(
    'refuses the global %s even when TypeScript knows it',
    async (name) => {
      const code = `export const x = ${name};`;
      const options = { lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'], types: [] };
      const programs = [programWith(join(root, WALLET_CORE), code, options)];
      const eslintWithDom = new ESLint({
        cwd: root,
        overrideConfig: [
          tseslint.configs.disableTypeChecked,
          { languageOptions: { parserOptions: { programs } } },
        ],
      });
      expect(await brokenRules(WALLET_CORE, code, eslintWithDom)).toContain('no-undef');
    },
  );

  test.each([
    ['eval', `export const x = eval('1');`, 'no-eval'],
    ['Function', `export const x = new Function('return fetch');`, 'no-new-func'],
    [
      'a declared constant',
      `declare const fetch: (url: string) => void; fetch('x');`,
      'no-restricted-syntax',
    ],
    [
      'a declared function',
      `declare function fetch(url: string): void; fetch('x');`,
      'no-restricted-syntax',
    ],
    [
      'a declared global',
      `declare global { const secret: string } export {};`,
      'no-restricted-syntax',
    ],
    [
      'a DOM type reference',
      `/// <reference lib="dom" />\nexport {};`,
      '@typescript-eslint/triple-slash-reference',
    ],
  ])('refuses to reach a global through %s', async (_, code, rule) => {
    expect(await brokenRules(WALLET_CORE, code)).toContain(rule);
  });

  test.each([
    `/* eslint-disable */ export const x = fetch;`,
    `// eslint-disable-next-line no-undef\nexport const x = fetch;`,
    `/* global fetch */ export const x = fetch;`,
  ])('ignores the comment in: %s', async (code) => {
    expect(await brokenRules(WALLET_CORE, code)).toContain('no-undef');
  });

  test.each(['js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx'])(
    'covers .%s files, also outside src',
    async (extension) => {
      for (const folder of ['src', 'src/deep/er', 'extra']) {
        const file = `packages/wallet-core/${folder}/probe.${extension}`;
        expect(await brokenRules(file, `export const x = fetch;`)).toContain('no-undef');
      }
    },
  );

  test('lists only approved packages in package.json', async () => {
    expect(await dependencies('wallet-core')).toSatisfy(areApproved(WALLET_CORE_IMPORTS));
  });

  test('does not compile when it uses the network', () => {
    expect(compile('export const x = new Uint8Array(32);')).toEqual([]);
    expect(compile(`export const x = fetch('https://example.com');`)).toContain('fetch');
    expect(compile('export const x = new WebSocket("wss://example.com");')).toContain('WebSocket');
    expect(compile('export const x = document.cookie;')).toContain('document');
    expect(compile('export const x = process.env;')).toContain('process');
  });
});

describe('blockchain-sdk', () => {
  const file = 'packages/blockchain-sdk/src/probe.ts';

  test('accepts its own files and the approved list', async () => {
    const code = `import type {} from '@kiwi-wallet/shared-types'; import './other.ts';`;
    expect(await brokenRules(file, code)).not.toContain('kiwi/blockchain-sdk-imports');
  });

  test.each([
    '@kiwi-wallet/wallet-core',
    '../../wallet-core/src/index.ts',
    'viem/accounts',
    '@scure/bip39',
    '@scure/bip32',
    '@noble/curves/secp256k1.js',
  ])('refuses to import %s', async (source) => {
    expect(await brokenRules(file, `import '${source}';`)).toContain('kiwi/blockchain-sdk-imports');
  });

  test('ignores comments that switch rules off', async () => {
    const code = `/* eslint-disable */ import '@kiwi-wallet/wallet-core';`;
    expect(await brokenRules(file, code)).toContain('kiwi/blockchain-sdk-imports');
  });

  test('lists only approved packages in package.json', async () => {
    expect(await dependencies('blockchain-sdk')).toSatisfy(areApproved(BLOCKCHAIN_SDK_IMPORTS));
  });
});

describe('ui and shared-types', () => {
  test.each([
    ['ui', '@kiwi-wallet/wallet-core'],
    ['ui', '@kiwi-wallet/blockchain-sdk'],
    ['ui', '../../wallet-core/src/index.ts'],
    ['shared-types', '@kiwi-wallet/wallet-core'],
    ['shared-types', 'viem'],
  ])('%s refuses to import %s', async (name, source) => {
    const file = `packages/${name}/src/probe.ts`;
    expect(await brokenRules(file, `import '${source}';`)).toContain(`kiwi/${name}-imports`);
  });

  test('ui may import its other dependencies', async () => {
    const code = `import { useState } from 'react'; export { useState };`;
    expect(await brokenRules('packages/ui/src/probe.ts', code)).toEqual([]);
  });
});

describe('every package', () => {
  test.each([
    `export const x = <p dangerouslySetInnerHTML={{ __html: '<b>hi</b>' }} />;`,
    `export const x = { dangerouslySetInnerHTML: { __html: '<b>hi</b>' } };`,
    `export const x = <iframe srcDoc="<b>hi</b>" />;`,
    `export const x = (el: HTMLElement) => { el.innerHTML = '<b>hi</b>'; };`,
    `export const x = (el: HTMLElement) => { el.insertAdjacentHTML('beforeend', '<b>hi</b>'); };`,
    `document.write('<b>hi</b>');`,
    `export const x = new DOMParser();`,
  ])('refuses raw HTML: %s', async (code) => {
    for (const file of ['apps/web/src/probe.tsx', 'packages/ui/src/probe.tsx']) {
      expect(await brokenRules(file, code)).toContain('no-restricted-syntax');
    }
  });

  test.each(['ethers', '@web3modal/ethers', '@reown/appkit', '@reown/appkit-adapter-wagmi'])(
    'refuses the banned package %s',
    async (source) => {
      const code = `import '${source}';`;
      expect(await brokenRules('apps/web/src/probe.ts', code)).toContain('no-restricted-imports');
    },
  );
});

async function dependencies(name: string): Promise<string[]> {
  const file = join(root, 'packages', name, 'package.json');
  const json = JSON.parse(await readFile(file, 'utf8')) as Record<string, object | undefined>;
  return ['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap((key) =>
    Object.keys(json[key] ?? {}),
  );
}

const areApproved = (approved: string[]) => (names: string[]) =>
  names.every((name) => approved.some((item) => item === name || item.startsWith(`${name}/`)));

/** Type-checks code as if it were a file in wallet-core. Returns the names TypeScript cannot find. */
function compile(code: string): string[] {
  const configFile = join(root, 'packages/wallet-core/tsconfig.json');
  const config = ts.readConfigFile(configFile, (path) => ts.sys.readFile(path));
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configFile));

  return ts
    .getPreEmitDiagnostics(programWith('probe.ts', code, options))
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '))
    .map((message) => /Cannot find name '(\w+)'/.exec(message)?.[1] ?? message);
}

/** A TypeScript program for one file that exists only in this test. */
function programWith(file: string, code: string, options: ts.CompilerOptions): ts.Program {
  const probe = file.replaceAll('\\', '/');
  const host = ts.createCompilerHost(options);
  const readSource = host.getSourceFile.bind(host);
  host.getSourceFile = (name, language) =>
    name === probe ? ts.createSourceFile(name, code, language) : readSource(name, language);
  return ts.createProgram([probe], options, host);
}
