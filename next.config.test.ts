import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import nextConfig from './next.config';

describe('next.config', () => {
  it('allows the Supabase Storage image host', () => {
    const patterns = nextConfig.images?.remotePatterns ?? [];
    expect(patterns.some((p) => p.hostname === 'vbjyqdmdqvnbkvzkgxvm.supabase.co')).toBe(true);
  });
});

describe('vercel.json', () => {
  const cfg = JSON.parse(readFileSync(new URL('./vercel.json', import.meta.url), 'utf8'));
  it('pins the Seoul APAC region', () => {
    expect(cfg.regions).toContain('icn1');
  });
  it('sets a 300s maxDuration for queue functions', () => {
    const fns = cfg.functions ?? {};
    const has300 = Object.values(fns).some((f) => (f as { maxDuration?: number }).maxDuration === 300);
    expect(has300).toBe(true);
  });
});
