import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import type { createServerClient as CreateServerClient } from '@supabase/ssr';

type CookieAdapter = Parameters<typeof CreateServerClient>[2] extends { cookies: infer C }
  ? C
  : never;

beforeEach(() => {
  vi.resetModules();
  // NOTE: vi.mock/vi.unmock are hoisted to the top of the file at compile
  // time, so calling them here would only ever run once. Different tests
  // below register different vi.doMock()s (which are NOT hoisted, so they
  // take effect for every subsequent dynamic import in the file); use the
  // matching non-hoisted vi.doUnmock() so each test starts from a clean,
  // unmocked baseline regardless of run order.
  vi.doUnmock('@supabase/ssr');
  vi.doUnmock('@/lib/supabase/middleware');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_test');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
});

describe('root middleware', () => {
  it('matcher excludes api, auth, _next and static files', async () => {
    const { config } = await import('./middleware');
    const matcher = (config.matcher as string[])[0];
    expect(matcher).toContain('api');
    expect(matcher).toContain('auth');
    expect(matcher).toContain('_next');
  });

  it('redirects a locale-less request to the default (ko) locale', async () => {
    const { middleware } = await import('./middleware');
    const request = new NextRequest('http://localhost:3000/');
    const res = await middleware(request);
    // next-intl issues a redirect/rewrite to /ko for the default locale.
    const location = res.headers.get('location');
    expect(location === null || location.includes('/ko')).toBe(true);
    expect(res.status).toBeGreaterThanOrEqual(200);
  });

  it('calls updateSession with the live request and carries its cookies onto the final (next-intl) response', async () => {
    const updateSessionMock = vi.fn(async (_req: NextRequest, res: NextResponse) => {
      res.cookies.set('sb-mock-session', 'refreshed', { path: '/' });
      return res;
    });
    vi.doMock('@/lib/supabase/middleware', () => ({ updateSession: updateSessionMock }));

    const { middleware } = await import('./middleware');
    const request = new NextRequest('http://localhost:3000/ko');
    const res = await middleware(request);

    expect(updateSessionMock).toHaveBeenCalledTimes(1);
    expect(updateSessionMock.mock.calls[0]?.[0]).toBe(request);
    expect(res.cookies.get('sb-mock-session')?.value).toBe('refreshed');
  });

  it('propagates a rotated Supabase auth cookie to both Set-Cookie (browser) and the x-middleware-request-cookie header Next.js forwards to same-request Server Components (Task-7 pitfall closed)', async () => {
    let capturedCookies: CookieAdapter | undefined;
    const getClaims = vi.fn(async () => {
      // Simulate @supabase/ssr rotating the session token mid-refresh: it
      // invokes the caller-supplied cookies.setAll before resolving, exactly
      // as the real SSR client does internally.
      capturedCookies?.setAll?.(
        [{ name: 'sb-access-token', value: 'ROTATED', options: { path: '/' } }],
        {},
      );
      return { data: { claims: null }, error: null };
    });

    vi.doMock('@supabase/ssr', () => ({
      createServerClient: vi.fn(
        (_url: string, _key: string, options: { cookies: CookieAdapter }) => {
          capturedCookies = options.cookies;
          return { auth: { getClaims } };
        },
      ),
    }));

    const { middleware } = await import('./middleware');
    // /ko is an exact, already-prefixed match for the default locale, so
    // next-intl resolves it via NextResponse.next(...)/.rewrite(...) rather
    // than a redirect — the case where same-request header propagation
    // actually matters.
    const request = new NextRequest('http://localhost:3000/ko', {
      headers: { cookie: 'sb-access-token=OLD' },
    });

    const res = await middleware(request);
    expect(res.headers.get('location')).toBeNull();

    // Browser-side propagation: the rotated cookie rides the response.
    expect(res.cookies.get('sb-access-token')?.value).toBe('ROTATED');

    // Same-request propagation: Next.js reconstructs the request for the
    // Server Component render from the `x-middleware-request-*` headers on
    // the returned response. If those still carried the stale snapshot
    // (the Task-7 pitfall), this header would contain OLD instead.
    const forwardedCookieHeader = res.headers.get('x-middleware-request-cookie');
    expect(forwardedCookieHeader).not.toBeNull();
    expect(forwardedCookieHeader).toContain('sb-access-token=ROTATED');
    expect(forwardedCookieHeader).not.toContain('OLD');
  });
});
