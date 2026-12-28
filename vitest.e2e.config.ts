import { defineConfig } from 'vitest/config';

// Needs Chrome, Foundry and a built extension, so it is not part of `pnpm check`.
export default defineConfig({
  test: {
    include: ['apps/extension/e2e/**/*.e2e.ts', 'packages/*/test/**/*.e2e.ts'],
    environment: 'node',
    // Every unlock takes about a second on purpose, and up to six on a slow computer.
    testTimeout: 90_000,
    hookTimeout: 60_000,
    // Each test continues where the last one stopped.
    bail: 1,
  },
});
