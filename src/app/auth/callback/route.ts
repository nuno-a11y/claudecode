import { NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { routing } from '@/i18n/routing';

// OAuth code -> session exchange. Lives OUTSIDE [locale] (middleware matcher
// excludes /auth), then redirects into the default-locale app.
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const next = searchParams.get('next') ?? `/${routing.defaultLocale}`;

  if (code) {
    const supabase = await createServerSupabase();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }
  return NextResponse.redirect(
    `${origin}/${routing.defaultLocale}/login?error=auth`,
  );
}
