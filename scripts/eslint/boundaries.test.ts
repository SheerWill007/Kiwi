import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import ts from 'typescript';
import tseslint from 'typescript-eslint';
import { describe, expect, test } from 'vitest';

import {
  BLOCKCHAIN_SDK_IMPORTS,
  WALLET_CORE_GLOBALS,
  WALLET_CORE_IMPORTS,
  WALLETCONNECT_IMPORTS,
} from './boundaries.js';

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

  test('accepts approved names and globals', async () => {
    const code = `
      import { secp256k1 } from '@noble/curves/secp256k1.js';
      import { hashMessage, hashTypedData as hash } from 'viem';
      export const x = [secp256k1, hashMessage, hash, crypto, TextEncoder];
    `;
    expect(await brokenRules(WALLET_CORE, code)).toEqual([]);
  });

  // viem is approved, but only for a few names. `http` is the function that opens connections.
  describe.each(['viem', 'not-approved'])('imports from %s', (name) => {
    test.each([
      ['a name', `import { http } from '${name}';`],
      ['a name next to an approved one', `import { hashMessage, http } from '${name}';`],
      ['a name disguised as an approved one', `import { http as hashMessage } from '${name}';`],
      ['a name in quotes', `import { "http" as x } from '${name}'; export { x };`],
      ['the default export', `import x from '${name}'; export { x };`],
      ['everything', `import * as x from '${name}'; export { x };`],
      ['its side effects', `import '${name}';`],
      ['a type', `import type { Transport } from '${name}';`],
      ['a re-export', `export { http } from '${name}';`],
      ['a disguised re-export', `export { http as hashMessage } from '${name}';`],
      ['a star re-export', `export * from '${name}';`],
      ['a dynamic import', `export const load = () => import('${name}');`],
      ['an import type', `export type T = import('${name}').Transport;`],
      ['an import assignment', `import x = require('${name}'); export { x };`],
    ])('refuses %s', async (_, code) => {
      expect(await brokenRules(WALLET_CORE, code)).toContain('kiwi/wallet-core-imports');
    });
  });

  test.each([
    ['the networking package', `import '@kiwi-wallet/blockchain-sdk';`],
    ['a path inside an approved package', `import '@kiwi-wallet/shared-types/other';`],
    ['a name every object has', `import 'constructor';`],
    ['a Node module', `import 'node:https';`],
    ['a remote module', `import 'https://example.com/x.js';`],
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

  test('declares exactly the approved globals', async () => {
    const file = join(root, 'packages/wallet-core/src/platform.d.ts');
    const source = ts.createSourceFile(file, await readFile(file, 'utf8'), ts.ScriptTarget.Latest);
    expect(declaredNames(source).sort()).toEqual([...WALLET_CORE_GLOBALS].sort());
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

  test('may use viem to encode, but not to connect or to sign', async () => {
    const using = (name: string) =>
      brokenRules(file, `import { ${name} } from 'viem'; export { ${name} };`);
    expect(await using('serializeTransaction')).toEqual([]);
    for (const name of ['http', 'createPublicClient', 'createWalletClient']) {
      expect(await using(name), name).toContain('kiwi/blockchain-sdk-imports');
    }
  });

  test.each(['fetch', 'WebSocket', 'XMLHttpRequest', 'navigator', 'globalThis', 'self'])(
    'reaches the network in one file only, so %s is refused elsewhere',
    async (name) => {
      const code = `export const x = ${name};`;
      expect(await brokenRules(file, code)).toContain('no-restricted-globals');
      const request = 'packages/blockchain-sdk/src/request.ts';
      expect(await brokenRules(request, code)).not.toContain('no-restricted-globals');
    },
  );

  test('ignores comments that switch rules off', async () => {
    const code = `/* eslint-disable */ import '@kiwi-wallet/wallet-core';`;
    expect(await brokenRules(file, code)).toContain('kiwi/blockchain-sdk-imports');
  });

  test('lists only approved packages in package.json', async () => {
    expect(await dependencies('blockchain-sdk')).toSatisfy(areApproved(BLOCKCHAIN_SDK_IMPORTS));
  });
});

describe('walletconnect', () => {
  const file = 'packages/walletconnect/src/probe.ts';

  test('accepts its own files and the approved list', async () => {
    const code = `
      import type { Address } from '@kiwi-wallet/shared-types';
      import { x25519 } from '@noble/curves/ed25519.js';
      import { seal } from './channel.ts';
      export const x = (address: Address) => [x25519, seal, address];
    `;
    expect(await brokenRules(file, code)).toEqual([]);
  });

  test.each([
    `import '@kiwi-wallet/wallet-core';`,
    `import '@kiwi-wallet/blockchain-sdk';`,
    `import '../../wallet-core/src/index.ts';`,
    `import '../../../apps/extension/src/background/service.ts';`,
    `import { secp256k1 } from '@noble/curves/secp256k1.js';`,
    `import { HDKey } from '@scure/bip32';`,
    `import { privateKeyToAccount } from 'viem/accounts';`,
    `import * as x from '@noble/curves/ed25519.js'; export { x };`,
    `import SignClient from '@walletconnect/sign-client'; export { SignClient };`,
    `/* eslint-disable */ import '@kiwi-wallet/wallet-core';`,
  ])('has nothing to do with accounts, and nobody else to help: %s', async (code) => {
    expect(await brokenRules(file, code)).toContain('kiwi/walletconnect-imports');
  });

  test.each(['fetch', 'WebSocket', 'XMLHttpRequest', 'navigator', 'globalThis', 'self'])(
    'reaches servers in two files only, so %s is refused elsewhere',
    async (name) => {
      const code = `export const x = ${name};`;
      expect(await brokenRules(file, code)).toContain('no-restricted-globals');
      for (const allowed of ['relay', 'hint']) {
        const way = `packages/walletconnect/src/${allowed}.ts`;
        expect(await brokenRules(way, code)).not.toContain('no-restricted-globals');
      }
    },
  );

  test('lists only approved packages in package.json', async () => {
    expect(await dependencies('walletconnect')).toSatisfy(areApproved(WALLETCONNECT_IMPORTS));
  });
});

describe('ui and shared-types', () => {
  test.each([
    ['ui', '@kiwi-wallet/wallet-core'],
    ['ui', '@kiwi-wallet/blockchain-sdk'],
    ['ui', '@kiwi-wallet/walletconnect'],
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

describe('where keys may be used', () => {
  const PAGE = 'apps/extension/src/app/screens/probe.tsx';

  test.each([
    `import { unlockWallet } from '@kiwi-wallet/wallet-core';`,
    `import type { WalletView } from '@kiwi-wallet/wallet-core';`,
    `export const load = () => import('@kiwi-wallet/wallet-core');`,
    `import '../../../../../packages/wallet-core/src/index.ts';`,
    `import { createWalletService } from '../../background/service.ts';`,
    `import '@kiwi-wallet/blockchain-sdk';`,
    `import '@kiwi-wallet/walletconnect';`,
  ])('the pages of the extension refuse: %s', async (code) => {
    expect(await brokenRules(PAGE, code)).toContain('kiwi/extension-pages-imports');
  });

  test('those pages may use the protocol, their own files and the interface library', async () => {
    const code = `
      import { Logo } from '@kiwi-wallet/ui';
      import { version } from '../../../package.json';
      import { LIMITS } from '../../protocol.ts';
      import { send } from '../client.ts';
      export const x = [Logo, version, LIMITS, send];
    `;
    expect(await brokenRules(PAGE, code)).toEqual([]);
  });

  const SCRIPT = 'apps/extension/src/page/probe.ts';

  test.each([
    `import { unlockWallet } from '@kiwi-wallet/wallet-core';`,
    `import '@kiwi-wallet/shared-types';`,
    `import { getAddress } from 'viem';`,
    `import { LIMITS } from '../protocol.ts';`,
    `import '../background/service.ts';`,
  ])('the scripts inside websites refuse: %s', async (code) => {
    expect(await brokenRules(SCRIPT, code)).toContain('kiwi/extension-page-scripts-imports');
    // Nor can a comment switch that off.
    const hidden = `/* eslint-disable */ ${code}`;
    expect(await brokenRules(SCRIPT, hidden)).toContain('kiwi/extension-page-scripts-imports');
  });

  test.each(['fetch("/")', 'new WebSocket("wss://x")', 'globalThis.fetch', 'self.fetch'])(
    'the scripts inside websites talk to nobody but Kiwi: %s',
    async (use) => {
      const code = `export const x = ${use};`;
      expect(await brokenRules(SCRIPT, code)).toContain('no-restricted-globals');
    },
  );

  test('the scripts inside websites may use each other, and the messages of Chrome', async () => {
    const code = `
      import { HELLO } from './wire.ts';
      export const say = () => chrome.runtime.sendMessage([HELLO, navigator.userActivation.hasBeenActive]);
    `;
    expect(await brokenRules(SCRIPT, code)).toEqual([]);
  });

  test.each([
    `import { unlockWallet } from '@kiwi-wallet/wallet-core';`,
    `import '../../../packages/wallet-core/src/index.ts';`,
    `import '@kiwi-wallet/walletconnect';`,
  ])('the web app refuses: %s', async (code) => {
    expect(await brokenRules('apps/web/src/probe.ts', code)).toContain('kiwi/web-imports');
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

  test.each([
    'ethers',
    '@web3modal/ethers',
    '@reown/appkit',
    '@reown/appkit-adapter-wagmi',
    '@reown/walletkit',
    '@walletconnect/sign-client',
  ])('refuses the banned package %s', async (source) => {
    const code = `import '${source}';`;
    for (const file of ['apps/web/src/probe.ts', 'apps/extension/src/background/probe.ts']) {
      expect(await brokenRules(file, code)).toContain('no-restricted-imports');
    }
  });
});

async function dependencies(name: string): Promise<string[]> {
  const file = join(root, 'packages', name, 'package.json');
  const json = JSON.parse(await readFile(file, 'utf8')) as Record<string, object | undefined>;
  return ['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap((key) =>
    Object.keys(json[key] ?? {}),
  );
}

const areApproved = (approved: object) => (names: string[]) =>
  names.every((name) =>
    Object.keys(approved).some((item) => item === name || item.startsWith(`${name}/`)),
  );

/** The names a file of declarations adds to the global scope. Interfaces add none. */
function declaredNames(source: ts.SourceFile): string[] {
  return source.statements.flatMap((statement) => {
    if (ts.isInterfaceDeclaration(statement)) return [];
    if (ts.isClassDeclaration(statement)) return [statement.name?.text ?? 'unnamed class'];
    if (!ts.isVariableStatement(statement)) return ['unexpected statement'];
    return statement.declarationList.declarations.map(({ name }) => name.getText(source));
  });
}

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
