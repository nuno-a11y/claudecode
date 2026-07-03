import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { serverEnv } from '@/lib/env';

// RLS-bypassing admin client. Server-only — used exclusively for money/job/order
// writes (P2/P3). Never import this into a client component.
export function createAdminSupabase() {
  const env = serverEnv();
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
