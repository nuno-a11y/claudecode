// Empty stub. The real `server-only` package throws at import time unless the
// `react-server` export condition is set (which Vitest does not set). Aliasing
// to this no-op lets Vitest import server-only modules (e.g. src/lib/supabase/admin.ts).
export {};
