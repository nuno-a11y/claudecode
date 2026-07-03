import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    // Default env stays 'node' so existing suites (incl. the live
    // rls.integration.test.ts, which needs real node/network behavior) are
    // unaffected. React component tests (*.test.tsx) opt into jsdom via the
    // match glob below so Testing Library can render them.
    environment: 'node',
    environmentMatchGlobs: [['**/*.test.tsx', 'jsdom']],
    include: [
      'src/**/*.test.ts', 'src/**/*.test.tsx',
      'tests/**/*.test.ts', 'tests/**/*.test.tsx',
      '*.test.ts',
    ],
    globals: false,
    setupFiles: ['./tests/setup.ts'],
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
