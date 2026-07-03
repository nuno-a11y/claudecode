import { createBrowserClient } from '@supabase/ssr';
import { publicEnv } from '@/lib/env';

export function createBrowserSupabase() {
  const env = publicEnv();
  return createBrowserClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
}
