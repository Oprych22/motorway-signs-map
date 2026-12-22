import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globals: false,
    testTimeout: 30_000,
    // For test.concurrent, in the slow script tests: each starts programs of its own.
    maxConcurrency: 3,
  },
});
