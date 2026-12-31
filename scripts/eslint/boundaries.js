// Which package may use what. Changing a list here is a security decision, so explain it in
// docs/decisions/. boundaries.test.ts checks that each rule really stops what it should.

import { ANY_NAME, importBoundary } from './import-boundary.js';
import { RAW_HTML } from './raw-html.js';

/**
 * Everything wallet-core may import, besides its own files: each module and the names it may take
 * from it. viem also has network code, so a whole package is never allowed.
 *
 * @type {Record<string, typeof ANY_NAME | string[]>}
 */
export const WALLET_CORE_IMPORTS = {
  '@kiwi-wallet/shared-types': ANY_NAME,
  // Keys. Only these may touch a secret.
  '@noble/curves/secp256k1.js': ['secp256k1'],
  '@noble/hashes/argon2.js': ['argon2id'],
  '@noble/hashes/sha3.js': ['keccak_256'],
  '@noble/hashes/utils.js': ['bytesToHex', 'hexToBytes'],
  '@scure/bip32': ['HDKey'],
  '@scure/bip39': ['entropyToMnemonic', 'mnemonicToEntropy', 'mnemonicToSeedSync'],
  '@scure/bip39/wordlists/english.js': ['wordlist'],
  // Encoding of public data.
  viem: ['getAddress', 'hashMessage', 'hashTypedData', 'isAddress', 'serializeTransaction'],
};

/**
 * Every global wallet-core may use besides JavaScript's own. `src/platform.d.ts` declares their types.
 * None of them can reach the network, storage or the page.
 */
export const WALLET_CORE_GLOBALS = ['crypto', 'TextDecoder', 'TextEncoder'];

/**
 * Everything blockchain-sdk may import, besides its own files.
 *
 * @type {Record<string, typeof ANY_NAME | string[]>}
 */
export const BLOCKCHAIN_SDK_IMPORTS = {
  '@kiwi-wallet/shared-types': ANY_NAME,
  // Encoding of public data. Its network code stays out: request.ts is the only way to a server.
  viem: [
    'decodeAbiParameters',
    'decodeFunctionData',
    'decodeFunctionResult',
    'encodeFunctionData',
    'erc1155Abi',
    'erc20Abi',
    'erc721Abi',
    'formatUnits',
    'getAddress',
    'getContractAddress',
    'hexToString',
    'isAddress',
    'multicall3Abi',
    'serializeTransaction',
    'zeroAddress',
  ],
};

/**
 * Everything walletconnect may import, besides its own files. It has keys of its own for talking to apps, and must never
 * see those of an account.
 *
 * @type {Record<string, typeof ANY_NAME | string[]>}
 */
export const WALLETCONNECT_IMPORTS = {
  '@kiwi-wallet/shared-types': ANY_NAME,
  '@noble/ciphers/chacha.js': ['chacha20poly1305'],
  '@noble/curves/ed25519.js': ['ed25519', 'x25519'],
  '@noble/hashes/hkdf.js': ['hkdf'],
  '@noble/hashes/sha2.js': ['sha256'],
  '@noble/hashes/utils.js': ['bytesToHex', 'concatBytes', 'hexToBytes', 'randomBytes'],
};

/**
 * Every way out of the browser. In blockchain-sdk, only request.ts may use two of them: `fetch` and `WebSocket`. In
 * walletconnect, relay.ts may use the second one and hint.ts the first.
 */
const WAYS_OUT = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'WebTransport',
  'EventSource',
  'navigator',
  'importScripts',
  'globalThis',
  'self',
];

export const CODE = '**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}';

const PACKAGES_OF_THE_WALLET = [
  '@kiwi-wallet/wallet-core',
  '@kiwi-wallet/blockchain-sdk',
  '@kiwi-wallet/walletconnect',
];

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
      'walletconnect-imports': importBoundary({
        root: 'packages/walletconnect/src',
        allow: WALLETCONNECT_IMPORTS,
        reason: 'walletconnect talks to strangers, so it may use only the approved list.',
      }),
      'ui-imports': importBoundary({
        root: 'packages/ui',
        deny: PACKAGES_OF_THE_WALLET,
        reason: 'Screens reach the wallet through an interface that each app provides.',
      }),
      'extension-pages-imports': importBoundary({
        root: 'apps/extension/src/app',
        files: ['apps/extension/src/protocol.ts', 'apps/extension/package.json'],
        deny: PACKAGES_OF_THE_WALLET,
        reason: 'Only the service worker opens the vault. Pages send it requests.',
      }),
      'extension-page-scripts-imports': importBoundary({
        root: 'apps/extension/src/page',
        allow: {},
        reason:
          'This runs inside every website. It stays small, and knows nothing about the wallet.',
      }),
      'web-imports': importBoundary({
        root: 'apps/web',
        deny: ['@kiwi-wallet/wallet-core', '@kiwi-wallet/walletconnect'],
        reason:
          'Keys live in the extension only. See docs/decisions/0007-keys-only-in-the-extension.md.',
      }),
      'shared-types-imports': importBoundary({
        root: 'packages/shared-types',
        allow: {},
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
    // Besides JavaScript's own built-ins, only the globals listed above exist here. `no-undef` reports
    // every other one, which covers fetch, WebSocket, document, chrome and anything browsers add later.
    languageOptions: {
      globals: {
        globalThis: 'off',
        ...Object.fromEntries(WALLET_CORE_GLOBALS.map((name) => [name, 'readonly'])),
      },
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
    // The one place that declares globals. boundaries.test.ts compares it with WALLET_CORE_GLOBALS.
    name: 'kiwi/wallet-core-platform',
    files: ['packages/wallet-core/src/platform.d.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    name: 'kiwi/blockchain-sdk',
    files: [`packages/blockchain-sdk/${CODE}`],
    ignores: ['packages/blockchain-sdk/test/**'],
    plugins,
    linterOptions: { noInlineConfig: true },
    rules: {
      'kiwi/blockchain-sdk-imports': 'error',
      'no-restricted-globals': [
        'error',
        ...WAYS_OUT.map((name) => ({ name, message: 'Only request.ts talks to servers.' })),
      ],
    },
  },
  {
    name: 'kiwi/blockchain-sdk-request',
    files: ['packages/blockchain-sdk/src/request.ts'],
    rules: { 'no-restricted-globals': 'off' },
  },
  {
    name: 'kiwi/walletconnect',
    files: [`packages/walletconnect/${CODE}`],
    ignores: ['packages/walletconnect/test/**'],
    plugins,
    linterOptions: { noInlineConfig: true },
    rules: {
      'kiwi/walletconnect-imports': 'error',
      'no-restricted-globals': [
        'error',
        ...WAYS_OUT.map((name) => ({
          name,
          message: 'Only relay.ts and hint.ts talk to servers.',
        })),
      ],
    },
  },
  {
    name: 'kiwi/walletconnect-servers',
    files: ['packages/walletconnect/src/relay.ts', 'packages/walletconnect/src/hint.ts'],
    rules: { 'no-restricted-globals': 'off' },
  },
  {
    name: 'kiwi/ui',
    files: [`packages/ui/${CODE}`],
    plugins,
    rules: { 'kiwi/ui-imports': 'error' },
  },
  {
    name: 'kiwi/extension-pages',
    files: [`apps/extension/src/app/${CODE}`],
    plugins,
    rules: { 'kiwi/extension-pages-imports': 'error' },
  },
  {
    name: 'kiwi/extension-page-scripts',
    files: [`apps/extension/src/page/${CODE}`],
    plugins,
    linterOptions: { noInlineConfig: true },
    rules: {
      'kiwi/extension-page-scripts-imports': 'error',
      'no-restricted-globals': [
        'error',
        // `navigator` also says whether somebody has used the page. The test of the finished file looks at what else is used.
        ...WAYS_OUT.filter((name) => name !== 'navigator').map((name) => ({
          name,
          message: 'Scripts inside websites talk to Kiwi only.',
        })),
      ],
    },
  },
  {
    name: 'kiwi/web',
    files: [`apps/web/${CODE}`],
    plugins,
    rules: { 'kiwi/web-imports': 'error' },
  },
  {
    name: 'kiwi/shared-types',
    files: [`packages/shared-types/${CODE}`],
    plugins,
    rules: { 'kiwi/shared-types-imports': 'error' },
  },
];
