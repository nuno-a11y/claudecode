import { afterEach, describe, expect, it, vi } from 'vitest';

const GOOD = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://vbjyqdmdqvnbkvzkgxvm.supabase.co',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abc123',
  SUPABASE_SECRET_KEY: 'sb_secret_xyz789',
  NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
};

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

async function loadEnv(overrides: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries({ ...GOOD, ...overrides })) {
    if (v === undefined) vi.stubEnv(k, ''); else vi.stubEnv(k, v);
  }
  return import('./env');
}

describe('env', () => {
  it('parses a valid server + public env', async () => {
    const { serverEnv, publicEnv } = await loadEnv({});
    expect(serverEnv().SUPABASE_SECRET_KEY).toBe('sb_secret_xyz789');
    expect(publicEnv().NEXT_PUBLIC_SUPABASE_URL).toContain('supabase.co');
  });
  it('throws when a required var is missing', async () => {
    const { serverEnv } = await loadEnv({ SUPABASE_SECRET_KEY: undefined });
    expect(() => serverEnv()).toThrow(/SUPABASE_SECRET_KEY/);
  });
  it('rejects a publishable key that is not sb_publishable_*', async () => {
    const { publicEnv } = await loadEnv({ NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'anon-legacy' });
    expect(() => publicEnv()).toThrow(/sb_publishable_/);
  });
  it('rejects a secret key that is not sb_secret_*', async () => {
    const { serverEnv } = await loadEnv({ SUPABASE_SECRET_KEY: 'sb_publishable_wrong' });
    expect(() => serverEnv()).toThrow(/sb_secret_/);
  });
  it('rejects a secret leaked through a NEXT_PUBLIC_ var', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_SECRET_KEY', 'sb_secret_leak');
    const { serverEnv } = await loadEnv({});
    expect(() => serverEnv()).toThrow(/NEXT_PUBLIC_SUPABASE_SECRET_KEY/);
  });
});
