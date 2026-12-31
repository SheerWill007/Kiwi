import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'apps/*',
      'packages/ui',
      {
        test: {
          name: 'wallet-core',
          environment: 'node',
          include: ['packages/wallet-core/test/**/*.test.ts'],
          // Opening a vault takes about a second, on purpose.
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      {
        test: {
          name: 'blockchain-sdk',
          environment: 'node',
          include: ['packages/blockchain-sdk/test/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'walletconnect',
          environment: 'node',
          include: ['packages/walletconnect/test/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'repo',
          environment: 'node',
          include: ['scripts/**/*.test.ts'],
          // These run the real ESLint, TypeScript and Vite, which take seconds to load on a busy machine.
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
