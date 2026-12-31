import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

import { boundaries, CODE } from './scripts/eslint/boundaries.js';
import { RAW_HTML } from './scripts/eslint/raw-html.js';

export default defineConfig(
  globalIgnores([
    'preview files/',
    '**/dist/',
    '**/*.generated.ts',
    'backend/target/',
    'contracts/cache/',
    'contracts/out/',
  ]),
  {
    files: [CODE],
    extends: [
      js.configs.recommended,
      tseslint.configs.strictTypeChecked,
      tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [{ name: 'ethers', message: 'Use viem.' }],
          patterns: [
            {
              group: ['@web3modal/*', '@reown/*', '@walletconnect/*'],
              message:
                'Kiwi has a client of its own. See docs/decisions/0025-a-walletconnect-client-of-our-own.md.',
            },
          ],
        },
      ],
      'no-restricted-syntax': ['error', ...RAW_HTML],
    },
  },
  { files: ['**/*.tsx'], extends: [reactHooks.configs.flat.recommended] },
  boundaries,
);
