import { NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { routing } from '@/i18n/routing';

async function handle(request: Request) {
  const { origin } = new URL(request.url);
  const supabase = await createServerSupabase();
  await supabase.auth.signOut();
  return NextResponse.redirect(`${origin}/${routing.defaultLocale}`, { status: 303 });
}

export const GET = handle;
export const POST = handle;
