import { defineConfig } from 'vitest/config';
import path from 'path';

// CI is true when running on GitHub Actions.
const isCI = process.env.CI === 'true';

export default defineConfig({
  resolve: {
    alias: [
      {
        find: '@yorkie-js/sdk/src',
        replacement: path.resolve(__dirname, '../sdk/src'),
      },
      {
        find: /^@yorkie-js\/sdk$/,
        replacement: path.resolve(__dirname, '../sdk/src/yorkie.ts'),
      },
    ],
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['test/**/*.test.ts'],
    testTimeout: isCI ? 20000 : 60000,
  },
});
