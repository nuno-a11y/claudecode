import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// @testing-library/react normally self-registers `afterEach(cleanup)` when it
// detects a global `afterEach` (Jest/Vitest `globals: true`). This harness runs
// with `globals: false` (vitest.config.ts), so that auto-detection never fires
// and jsdom accumulates DOM from every prior *.test.tsx render across a file.
// Wire cleanup explicitly instead of flipping on vitest's globals.
afterEach(() => {
  cleanup();
});
