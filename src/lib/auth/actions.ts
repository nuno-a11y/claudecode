'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { Provider } from '@supabase/supabase-js';
import { createServerSupabase } from '@/lib/supabase/server';
import { ROUTE } from '@/lib/constants';
import { publicEnv } from '@/lib/env';

async function signInWithProvider(provider: Provider) {
  const supabase = await createServerSupabase();
  const origin =
    (await headers()).get('origin') ?? publicEnv().NEXT_PUBLIC_APP_URL;
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: { redirectTo: `${origin}${ROUTE.AUTH_CALLBACK}` },
  });
  if (error) throw error;
  if (data.url) redirect(data.url);
}

export async function signInWithKakao() {
  await signInWithProvider('kakao');
}

export async function signInWithGoogle() {
  await signInWithProvider('google');
}

export async function signOut() {
  const supabase = await createServerSupabase();
  await supabase.auth.signOut();
  redirect('/');
}
