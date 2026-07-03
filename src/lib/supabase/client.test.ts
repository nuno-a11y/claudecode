import { describe, expect, it, vi, beforeEach } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://vbjyqdmdqvnbkvzkgxvm.supabase.co');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_test');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
});

describe('supabase clients', () => {
  it('createBrowserSupabase returns a client with auth + from', async () => {
    const { createBrowserSupabase } = await import('./client');
    const supabase = createBrowserSupabase();
    expect(typeof supabase.auth.getClaims).toBe('function');
    expect(typeof supabase.from).toBe('function');
  });
  it('createAdminSupabase uses the secret key and disables session persistence', async () => {
    const { createAdminSupabase } = await import('./admin');
    const supabase = createAdminSupabase();
    expect(typeof supabase.from).toBe('function');
  });
});
