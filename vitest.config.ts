import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const sdk = (f: string) => fileURLToPath(new URL(`./plugin-sdk/${f}`, import.meta.url));

export default defineConfig({
  resolve: {
    // Plugin code imports the SDK by name (see plugin-sdk/index.ts); `testing` first so it wins.
    alias: [
      { find: '@gutemusik/sdk/testing', replacement: sdk('testing.ts') },
      { find: '@gutemusik/sdk', replacement: sdk('index.ts') },
    ],
  },
  test: {
    globals: true,
    environment: 'node',
  },
});
