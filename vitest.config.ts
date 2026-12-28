import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'apps/*',
      'packages/ui',
      {
        test: {
          name: 'repo',
          environment: 'node',
          include: ['scripts/**/*.test.ts'],
          // These run the real ESLint and TypeScript, which take seconds to load on a busy machine.
          testTimeout: 60_000,
        },
      },
    ],
  },
});
