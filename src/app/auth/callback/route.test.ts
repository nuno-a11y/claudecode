import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { routing } from '@/i18n/routing';

const exchangeCodeForSession = vi.fn();

vi.mock('@/lib/supabase/server', () => ({
  createServerSupabase: async () => ({ auth: { exchangeCodeForSession } }),
}));

const ORIGIN = 'http://localhost:3000';

function makeRequest(params: Record<string, string> = {}) {
  const url = new URL(`${ORIGIN}/auth/callback`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return new NextRequest(url);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GET /auth/callback', () => {
  it('exchanges a valid code and redirects to the default locale when no next is given', async () => {
    exchangeCodeForSession.mockResolvedValue({ error: null });
    const { GET } = await import('./route');

    const res = await GET(makeRequest({ code: 'abc123' }));

    expect(res.headers.get('location')).toBe(`${ORIGIN}/${routing.defaultLocale}`);
    expect(exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(exchangeCodeForSession).toHaveBeenCalledWith('abc123');
  });

  it('redirects to a safe next path on success', async () => {
    exchangeCodeForSession.mockResolvedValue({ error: null });
    const { GET } = await import('./route');

    const res = await GET(makeRequest({ code: 'abc123', next: '/ko/create' }));

    expect(res.headers.get('location')).toBe(`${ORIGIN}/ko/create`);
  });

  it.each([
    ['userinfo@host smuggle', '@evil.com'],
    ['protocol-relative', '//evil.com'],
    ['absolute URL with scheme', 'https://evil.com'],
    ['backslash trick', '/\\evil.com'],
  ])('falls back to the safe default for malicious next (%s)', async (_label, malicious) => {
    exchangeCodeForSession.mockResolvedValue({ error: null });
    const { GET } = await import('./route');

    const res = await GET(makeRequest({ code: 'abc123', next: malicious }));
    const location = res.headers.get('location');

    expect(location).toBe(`${ORIGIN}/${routing.defaultLocale}`);
    expect(location).not.toBeNull();
    expect(new URL(location!).host).toBe('localhost:3000');
    expect(location).not.toContain('evil.com');
  });

  it('redirects to the login error page and does not exchange when there is no code', async () => {
    const { GET } = await import('./route');

    const res = await GET(makeRequest());

    expect(res.headers.get('location')).toBe(
      `${ORIGIN}/${routing.defaultLocale}/login?error=auth`,
    );
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it('redirects to the login error page when the code exchange errors', async () => {
    exchangeCodeForSession.mockResolvedValue({ error: new Error('exchange failed') });
    const { GET } = await import('./route');

    const res = await GET(makeRequest({ code: 'bad-code' }));

    expect(res.headers.get('location')).toBe(
      `${ORIGIN}/${routing.defaultLocale}/login?error=auth`,
    );
    expect(exchangeCodeForSession).toHaveBeenCalledWith('bad-code');
  });
});
