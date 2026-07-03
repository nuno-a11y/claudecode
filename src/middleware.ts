import createMiddleware from 'next-intl/middleware';
import { NextResponse, type NextRequest } from 'next/server';
import { routing } from '@/i18n/routing';
import { updateSession } from '@/lib/supabase/middleware';

const handleI18n = createMiddleware(routing);

/**
 * Composition order matters here (carry-forward correctness note from
 * Task 7 — see src/lib/supabase/middleware.ts):
 *
 * Next.js forwards a middleware's *request*-side changes to the same-
 * request Server Component render only via the `x-middleware-request-*`
 * headers baked onto the *returned response* by `NextResponse.next({
 * request })` / `NextResponse.rewrite(url, { request })` — and that baking
 * happens synchronously, as a one-time snapshot of `request.headers`, at
 * the moment those helpers are called. Mutating `request.cookies` *after*
 * that snapshot was taken (even on the very same `request` object) does
 * NOT retroactively update an already-built response.
 *
 * next-intl's `createMiddleware(routing)(request)` builds its response via
 * exactly those helpers. If we ran it first and only afterwards called
 * `updateSession(request, intlResponse)` (mutating `request.cookies` when
 * Supabase rotates the auth token), the rotated cookie would reach the
 * browser via Set-Cookie, but same-request Server Components would still
 * read the *stale* session cookie from next-intl's already-baked snapshot
 * — reintroducing the Task-7 pitfall this middleware exists to close.
 *
 * So: refresh the Supabase session FIRST (mutating `request.cookies` in
 * place), and only THEN run next-intl against the now-refreshed `request`.
 * next-intl's own snapshot is then guaranteed to include the rotated
 * cookie. A throwaway response is handed to `updateSession` purely as a
 * cookie carrier; we copy whatever it wrote onto next-intl's real response
 * afterward so the browser gets the Set-Cookie too. If next-intl decides
 * to redirect, none of the snapshot machinery matters — a redirect ends
 * the request outright, and the browser will simply re-request with the
 * cookie set below already applied.
 */
export async function middleware(request: NextRequest) {
  const sessionResponse = await updateSession(request, NextResponse.next());

  const response = handleI18n(request);

  for (const cookie of sessionResponse.cookies.getAll()) {
    response.cookies.set(cookie);
  }

  return response;
}

export const config = {
  // Skip API routes, the OAuth callback/signout (outside [locale]), Next
  // internals, Vercel internals, and any path with a file extension.
  matcher: ['/((?!api|auth|_next|_vercel|.*\\..*).*)'],
};
