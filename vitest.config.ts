import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Tests import the published specifier but exercise the working tree, not a
  // stale dist/. Mirrors `paths` in tsconfig.json.
  resolve: {
    alias: {
      '@axium-lab/http-tools': new URL('./src/index.ts', import.meta.url).pathname,
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
