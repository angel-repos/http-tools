import { configDefaults, defineConfig } from 'vitest/config';

/**
 * `tests/manual` calls a public API over the internet, so it never runs with `test`: a suite
 * that fails without a network says nothing about the code. `bun run test:manual` runs it.
 */
const manual = process.env.HTTP_TOOLS_MANUAL === '1';

export default defineConfig({
  // Tests import the published specifier but exercise the working tree, not a stale dist/.
  // Mirrors `paths` in tsconfig.json.
  resolve: {
    alias: {
      '@axium-lab/http-tools': new URL('./src/index.ts', import.meta.url).pathname,
    },
  },
  test: {
    include: manual ? ['tests/manual/**/*.test.ts'] : ['tests/**/*.test.ts'],
    exclude: manual ? configDefaults.exclude : [...configDefaults.exclude, 'tests/manual/**'],
  },
});
