import { createServerClient } from '@supabase/ssr';
import type { NextRequest, NextResponse } from 'next/server';
import { publicEnv } from '@/lib/env';

/**
 * Refresh the Supabase session on every matched request. Reads cookies from the
 * incoming request and writes any rotated auth cookies onto the response that
 * next-intl already produced (see src/middleware.ts). Uses getClaims() — never
 * getSession() — so authorization decisions trust a verified token.
 *
 * IMPORTANT — response-recreation gap (cross-task note for Task 10):
 * The `setAll` cookie adapter below dual-writes rotated cookies onto both
 * `request.cookies` and `response.cookies`. Writing to `request.cookies` here
 * does NOT, by itself, propagate the refreshed cookies to Server Components
 * rendered later in this same request — `request` is a local object inside
 * this helper, not the one the framework continues routing with. The root
 * middleware (`src/middleware.ts`, Task 10) MUST rebuild the final response
 * from this function's *mutated* `request` (e.g. `NextResponse.next({ request })`)
 * after calling `updateSession`, then merge in next-intl's response, rather than
 * only returning the `response` this function hands back. Skipping that rebuild
 * step can desync the browser and server cookie state and terminate sessions
 * prematurely — this is the canonical Supabase SSR middleware guidance. This
 * function's own runtime behavior does not change based on this note; it is
 * documentation for the caller.
 */
export async function updateSession(
  request: NextRequest,
  response: NextResponse,
): Promise<NextResponse> {
  const env = publicEnv();
  const supabase = createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    },
  );

  // Triggers a token refresh if needed and re-emits cookies via setAll above.
  await supabase.auth.getClaims();

  return response;
}
