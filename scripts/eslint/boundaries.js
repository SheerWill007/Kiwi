// Which package may use what. Changing a list here is a security decision, so explain it in
// docs/decisions/. boundaries.test.ts checks that each rule really stops what it should.

import { importBoundary } from './import-boundary.js';
import { RAW_HTML } from './raw-html.js';

/** Everything wallet-core may import, besides its own files. */
export const WALLET_CORE_IMPORTS = ['@kiwi-wallet/shared-types'];

/** Everything blockchain-sdk may import, besides its own files. */
export const BLOCKCHAIN_SDK_IMPORTS = ['@kiwi-wallet/shared-types'];

export const CODE = '**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}';

const plugins = {
  kiwi: {
    rules: {
      'wallet-core-imports': importBoundary({
        root: 'packages/wallet-core/src',
        allow: WALLET_CORE_IMPORTS,
        reason: 'wallet-core handles keys, so it may use only the approved list.',
      }),
      'blockchain-sdk-imports': importBoundary({
        root: 'packages/blockchain-sdk/src',
        allow: BLOCKCHAIN_SDK_IMPORTS,
        reason: 'blockchain-sdk must never handle keys, so it may use only the approved list.',
      }),
      'ui-imports': importBoundary({
        root: 'packages/ui',
        deny: ['@kiwi-wallet/wallet-core', '@kiwi-wallet/blockchain-sdk'],
        reason: 'Screens reach the wallet through an interface that each app provides.',
      }),
      'shared-types-imports': importBoundary({
        root: 'packages/shared-types',
        allow: [],
        reason: 'Every package uses shared-types, so it depends on nothing.',
      }),
    },
  },
};

const HIDDEN_GLOBAL = 'Declaring a global here would hide it from the boundary check.';

/** @type {import('eslint').Linter.Config[]} */
export const boundaries = [
  {
    name: 'kiwi/wallet-core',
    files: [`packages/wallet-core/${CODE}`],
    ignores: ['packages/wallet-core/test/**'],
    plugins,
    // Comments inside the package cannot switch these rules off.
    linterOptions: { noInlineConfig: true },
    // Only JavaScript's own built-ins exist here. `no-undef` reports every other global, which
    // covers fetch, WebSocket, document, chrome and anything browsers add later.
    languageOptions: {
      globals: { globalThis: 'off' },
      // `no-undef` accepts every name in this list of type libraries. Left out, the list comes from
      // tsconfig.json, and adding "DOM" there would allow WebSocket, Worker and most of the browser.
      parserOptions: { lib: ['es2023'] },
    },
    rules: {
      'kiwi/wallet-core-imports': 'error',
      'no-undef': 'error',
      'no-eval': 'error',
      'no-new-func': 'error',
      // Without these two, `declare const fetch: any` or a DOM type reference would hide a global
      // from the rules above.
      'no-restricted-syntax': [
        'error',
        ...RAW_HTML,
        {
          selector:
            ':matches(VariableDeclaration, TSDeclareFunction, ClassDeclaration)[declare=true]',
          message: HIDDEN_GLOBAL,
        },
        { selector: 'TSModuleDeclaration', message: HIDDEN_GLOBAL },
      ],
      '@typescript-eslint/triple-slash-reference': [
        'error',
        { lib: 'never', path: 'never', types: 'never' },
      ],
    },
  },
  {
    name: 'kiwi/blockchain-sdk',
    files: [`packages/blockchain-sdk/${CODE}`],
    ignores: ['packages/blockchain-sdk/test/**'],
    plugins,
    linterOptions: { noInlineConfig: true },
    rules: { 'kiwi/blockchain-sdk-imports': 'error' },
  },
  {
    name: 'kiwi/ui',
    files: [`packages/ui/${CODE}`],
    plugins,
    rules: { 'kiwi/ui-imports': 'error' },
  },
  {
    name: 'kiwi/shared-types',
    files: [`packages/shared-types/${CODE}`],
    plugins,
    rules: { 'kiwi/shared-types-imports': 'error' },
  },
];
