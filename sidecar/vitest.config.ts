import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['__tests__/**/*.test.ts'],
    setupFiles: ['__tests__/setup/resetCaches.ts'],
    testTimeout: 10000,
    // Concurrent Chromium and native helper launches can exhaust Windows runner resources.
    ...(process.platform === 'win32' ? { maxWorkers: 2 } : {}),
  },
});
