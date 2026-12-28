import { defineConfig } from 'vitest/config';

// Needs Chrome, Foundry, Rust, PostgreSQL and Redis. `pnpm test:services` builds and starts what it can.
export default defineConfig({
  test: {
    include: ['apps/extension/e2e/**/*.services.ts'],
    environment: 'node',
    // The indexer looks at the blockchain every 12 seconds, so news take a while.
    testTimeout: 90_000,
    hookTimeout: 90_000,
    // Each test continues where the last one stopped.
    bail: 1,
  },
});
