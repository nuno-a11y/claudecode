import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import type { createServerClient as CreateServerClient } from '@supabase/ssr';

type CookieAdapter = Parameters<typeof CreateServerClient>[2] extends { cookies: infer C }
  ? C
  : never;

beforeEach(() => {
  vi.resetModules();
  vi.unmock('@supabase/ssr');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_test');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
});

describe('updateSession', () => {
  it('returns the passed response for an anonymous request without throwing', async () => {
    const { updateSession } = await import('./middleware');
    const request = new NextRequest('http://localhost:3000/ko');
    const response = NextResponse.next();
    const result = await updateSession(request, response);
    expect(result).toBe(response);
  });

  it('dual-writes rotated cookies onto request + response via setAll, driven by getClaims', async () => {
    let capturedCookies: CookieAdapter | undefined;
    const getClaims = vi.fn(async () => {
      // Simulate the ssr client rotating the session token mid-refresh: it
      // invokes the caller-supplied cookies.setAll before resolving, exactly
      // as @supabase/ssr does internally.
      capturedCookies?.setAll?.(
        [{ name: 'sb-access-token', value: 'NEW', options: { path: '/' } }],
        {},
      );
      return { data: { claims: null }, error: null };
    });

    vi.doMock('@supabase/ssr', () => ({
      createServerClient: vi.fn((_url: string, _key: string, options: { cookies: CookieAdapter }) => {
        capturedCookies = options.cookies;
        return { auth: { getClaims } };
      }),
    }));

    const { updateSession } = await import('./middleware');
    const request = new NextRequest('http://localhost:3000/ko');
    const response = NextResponse.next();

    const result = await updateSession(request, response);

    expect(getClaims).toHaveBeenCalledTimes(1);
    expect(request.cookies.get('sb-access-token')?.value).toBe('NEW');
    expect(response.cookies.get('sb-access-token')?.value).toBe('NEW');
    expect(result).toBe(response);
  });
});
