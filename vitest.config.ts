import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts', '*.test.ts'],
    globals: false,
    // Integration suites (e.g. rls.integration.test.ts) hit the live cloud DB
    // over the network; raise the ceilings so real round-trips don't time out.
    // Pure unit tests are unaffected — this only lifts the maximum.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    server: {
      // next-intl's middleware build does `import ... from 'next/server'`
      // without an extension. Next's package.json has no "exports" map, so
      // when this dependency is left externalized, Node's native ESM
      // loader (which — unlike Vite's resolver — never infers extensions)
      // fails to resolve it. Inlining forces Vite's own resolver to handle
      // it instead, which resolves extension-less subpaths correctly.
      deps: {
        inline: ['next-intl'],
      },
    },
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // server-only throws outside an RSC bundle; stub it for unit tests.
      'server-only': fileURLToPath(new URL('./tests/stubs/server-only.ts', import.meta.url)),
    },
  },
});
