/**
 * RLS + trigger integration tests — run against the LIVE cloud Supabase project.
 *
 * The task brief targeted a LOCAL `supabase start` stack, but Docker is not
 * available here, so this suite is adapted to the linked cloud project whose
 * schema (0001_init_schema.sql) is already applied. Credentials come from
 * `.env.local` (gitignored) — never hardcoded.
 *
 * Gating: if the three Supabase env vars are absent, the whole suite is
 * `describe.skip`ped so `npm test` stays green in CI without creds. When the
 * vars ARE present (as they are locally), the suite RUNS against the cloud DB.
 *
 * Isolation & cleanup: every test user is created via the admin client with a
 * unique `crypto.randomUUID()` email and its id tracked; `afterAll` deletes
 * them all (FK ON DELETE CASCADE removes their profiles/ledger/jobs/orders),
 * so nothing is left behind on the shared project even if a test fails.
 *
 * What this proves live:
 *   1. handle_new_user trigger auto-creates a profile (locale 'ko', balance 0).
 *   2. RLS SELECT-own isolation (profiles + seeded orders row).
 *   3. Client (publishable-key) INSERT rejected on ledger/jobs/orders.
 *   4. Task-4 fix #1: authed client cannot change profiles.credit_balance
 *      (column not granted) but CAN change display_name (granted).
 *   5. Task-4 fix #2: sync trigger caches a purchase; enforce_credit_balance
 *      rejects an overdraft debit and the balance stays >= 0.
 *   6. credits_ledger is append-only to clients (UPDATE/DELETE are no-ops).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// --- Resolve Supabase credentials ------------------------------------------
// vitest/Vite does NOT auto-load `.env.local`, so parse it into a module-local
// object. We read from that object directly (never via `process.env.X` dotted
// access, which Vite statically inlines to undefined at transform time), with
// a real runtime `process.env[k]` lookup as an override for CI.
function parseEnvLocal(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    // this file: src/lib/supabase/ -> repo root is three levels up.
    const envPath = fileURLToPath(new URL('../../../.env.local', import.meta.url));
    const raw = readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      out[key] = val;
    }
  } catch {
    // File absent — suite will skip below.
  }
  return out;
}

const fileEnv = parseEnvLocal();
const pickEnv = (key: string): string => process.env[key] ?? fileEnv[key] ?? '';

// NB: do NOT name this `URL` — a module-level `const URL` would shadow the
// global URL class used above in parseEnvLocal and blow up via the TDZ.
const SUPABASE_URL = pickEnv('NEXT_PUBLIC_SUPABASE_URL');
const PUBLISHABLE = pickEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
const SECRET = pickEnv('SUPABASE_SECRET_KEY');
const hasCreds = Boolean(SUPABASE_URL && PUBLISHABLE && SECRET);

// Skip cleanly when creds are absent so CI without secrets stays green.
const suite = hasCreds ? describe : describe.skip;

function adminClient(): SupabaseClient {
  return createClient(SUPABASE_URL, SECRET, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function anonClient(): SupabaseClient {
  // Publishable key => RLS is ENFORCED (acts as the client-side/anon role).
  return createClient(SUPABASE_URL, PUBLISHABLE, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// Combine the useful surfaces of a PostgrestError for message assertions.
function errText(error: { message?: string; details?: string; hint?: string } | null): string {
  if (!error) return '';
  return `${error.message ?? ''} ${error.details ?? ''} ${error.hint ?? ''}`;
}

suite('RLS + triggers (live cloud Supabase)', () => {
  let admin: SupabaseClient;
  const createdUserIds: string[] = [];

  // Create a confirmed auth user (fires on_auth_user_created), sign in with the
  // publishable key to get an RLS-enforced authed client, and track for cleanup.
  async function makeUser(opts: { locale?: string } = {}) {
    const email = `rls_${randomUUID()}@example.com`;
    const password = `Pw_${randomUUID()}`;
    const user_metadata: Record<string, string> = { name: 'RLS Test User' };
    if (opts.locale) user_metadata.locale = opts.locale;

    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata,
    });
    if (error) throw error;
    const userId = data.user!.id;
    createdUserIds.push(userId);

    const client = anonClient();
    const { error: signInErr } = await client.auth.signInWithPassword({ email, password });
    if (signInErr) throw signInErr;
    return { client, userId, email };
  }

  beforeAll(() => {
    admin = adminClient();
  });

  afterAll(async () => {
    if (!hasCreds) return;
    // Guaranteed cleanup even if assertions threw. CASCADE removes owned rows.
    for (const id of createdUserIds) {
      try {
        await admin.auth.admin.deleteUser(id);
      } catch {
        // best-effort; a leaked user is worse than a noisy log but we don't
        // want cleanup of later ids to abort on one failure.
      }
    }
  });

  // 1. handle_new_user trigger ------------------------------------------------
  it('handle_new_user auto-creates a profile (locale ko, credit_balance 0)', async () => {
    // No locale in metadata -> trigger coalesce falls back to the 'ko' default.
    const { client, userId } = await makeUser();
    const { data, error } = await client
      .from('profiles')
      .select('id, locale, credit_balance')
      .eq('id', userId)
      .single();
    expect(error).toBeNull();
    expect(data!.id).toBe(userId);
    expect(data!.locale).toBe('ko');
    expect(data!.credit_balance).toBe(0);
  });

  // 2. RLS SELECT-own isolation ----------------------------------------------
  it('SELECT-own: a user cannot read another user profile', async () => {
    const a = await makeUser();
    const b = await makeUser();

    // A reads its own profile: visible.
    const own = await a.client.from('profiles').select('id').eq('id', a.userId);
    expect(own.error).toBeNull();
    expect(own.data).toHaveLength(1);

    // A tries to read B's profile: RLS hides it (empty, not an error).
    const cross = await a.client.from('profiles').select('id').eq('id', b.userId);
    expect(cross.error).toBeNull();
    expect(cross.data).toEqual([]);
  });

  it('SELECT-own: a seeded order is visible to its owner and hidden from others', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const { data: seeded, error: seedErr } = await admin
      .from('orders')
      .insert({
        user_id: a.userId,
        provider: 'payapp',
        provider_payment_id: `mo_${randomUUID()}`,
        amount_minor: 1000,
        credits_granted: 10,
        status: 'pending',
      })
      .select('id')
      .single();
    expect(seedErr).toBeNull();
    const orderId = seeded!.id;

    const ownerView = await a.client.from('orders').select('id').eq('id', orderId);
    expect(ownerView.error).toBeNull();
    expect(ownerView.data).toHaveLength(1);

    const otherView = await b.client.from('orders').select('id').eq('id', orderId);
    expect(otherView.error).toBeNull();
    expect(otherView.data).toEqual([]);
  });

  // 3. Client write rejection -------------------------------------------------
  // Payloads below are all schema-valid, so the only possible failure is the
  // absence of an INSERT policy => the error MUST be an RLS violation.
  it('denies client INSERT into credits_ledger', async () => {
    const { client, userId } = await makeUser();
    const { error } = await client
      .from('credits_ledger')
      .insert({ user_id: userId, delta: 1000, reason: 'purchase' });
    expect(error).not.toBeNull(); // no INSERT policy => RLS violation
    expect(errText(error)).toMatch(/row-level security/i);
  });

  it('denies client INSERT into generation_jobs', async () => {
    const { client, userId } = await makeUser();
    const { error } = await client
      .from('generation_jobs')
      .insert({ user_id: userId, model: 'gpt_image_2', quality: 'medium', credits_cost: 1 });
    expect(error).not.toBeNull();
    expect(errText(error)).toMatch(/row-level security/i);
  });

  it('denies client INSERT into orders', async () => {
    const { client, userId } = await makeUser();
    const { error } = await client.from('orders').insert({
      user_id: userId,
      provider: 'payapp',
      provider_payment_id: `m_${randomUUID()}`,
      amount_minor: 1000,
      credits_granted: 1,
    });
    expect(error).not.toBeNull();
    expect(errText(error)).toMatch(/row-level security/i);
  });

  it('client UPDATE and DELETE on orders are no-ops (row unchanged, still present)', async () => {
    // No UPDATE/DELETE policy => the row is filtered out => 0 rows affected,
    // not an error. Prove the seeded row is neither mutated nor removed.
    const { client, userId } = await makeUser();
    const { data: seeded, error: seedErr } = await admin
      .from('orders')
      .insert({
        user_id: userId,
        provider: 'payapp',
        provider_payment_id: `mo_${randomUUID()}`,
        amount_minor: 1000,
        credits_granted: 1,
        status: 'pending',
      })
      .select('id')
      .single();
    expect(seedErr).toBeNull();
    const orderId = seeded!.id;

    await client.from('orders').update({ status: 'paid' }).eq('id', orderId);
    await client.from('orders').delete().eq('id', orderId);

    const { data: after, error: afterErr } = await admin
      .from('orders')
      .select('status')
      .eq('id', orderId)
      .single();
    expect(afterErr).toBeNull();
    expect(after!.status).toBe('pending'); // unchanged and still present
  });

  // 6. credits_ledger append-only intent via RLS -----------------------------
  it('credits_ledger is append-only to clients (UPDATE/DELETE are no-ops)', async () => {
    const { client, userId } = await makeUser();
    const { data: seeded, error: seedErr } = await admin
      .from('credits_ledger')
      .insert({
        user_id: userId,
        delta: 5,
        reason: 'purchase',
        provider_payment_id: `pp_${randomUUID()}`,
      })
      .select('id, delta')
      .single();
    expect(seedErr).toBeNull();
    const ledgerId = seeded!.id;

    // Client CAN read its own ledger row (SELECT-own policy)...
    const readOwn = await client.from('credits_ledger').select('id, delta').eq('id', ledgerId);
    expect(readOwn.error).toBeNull();
    expect(readOwn.data).toHaveLength(1);

    // ...but cannot mutate or delete it (no UPDATE/DELETE policy => no-op).
    await client.from('credits_ledger').update({ delta: 99999 }).eq('id', ledgerId);
    await client.from('credits_ledger').delete().eq('id', ledgerId);

    const after = await admin
      .from('credits_ledger')
      .select('id, delta')
      .eq('id', ledgerId)
      .single();
    expect(after.error).toBeNull();
    expect(after.data!.delta).toBe(5); // unchanged and still present
  });

  // 4. Task-4 fix #1: column-scoped profiles UPDATE ---------------------------
  it('Task-4 fix #1: client cannot change credit_balance but CAN change display_name', async () => {
    const { client, userId } = await makeUser();

    const before = await client
      .from('profiles')
      .select('credit_balance')
      .eq('id', userId)
      .single();
    expect(before.error).toBeNull();
    expect(before.data!.credit_balance).toBe(0);

    // Attempt to write a NON-granted column: must NOT change the value.
    // (UPDATE was revoked then re-granted only for display_name/avatar_url/locale,
    // so PostgREST returns a permission error for credit_balance.)
    const bad = await client
      .from('profiles')
      .update({ credit_balance: 999_999 })
      .eq('id', userId)
      .select();
    expect(bad.error).not.toBeNull();

    // Authoritative check via admin: balance is unchanged.
    const afterBad = await admin
      .from('profiles')
      .select('credit_balance')
      .eq('id', userId)
      .single();
    expect(afterBad.error).toBeNull();
    expect(afterBad.data!.credit_balance).toBe(0);

    // Granted column update succeeds.
    const good = await client
      .from('profiles')
      .update({ display_name: 'Renamed By Client' })
      .eq('id', userId)
      .select('display_name')
      .single();
    expect(good.error).toBeNull();
    expect(good.data!.display_name).toBe('Renamed By Client');
  });

  // 5. Task-4 fix #2: sync-cache + balance guard ------------------------------
  it('Task-4 fix #2: purchase syncs cache; overdraft debit is rejected, balance stays >= 0', async () => {
    const { client, userId } = await makeUser();

    // Admin inserts a +5 purchase -> sync trigger caches credit_balance = 5.
    const purchase = await admin.from('credits_ledger').insert({
      user_id: userId,
      delta: 5,
      reason: 'purchase',
      provider_payment_id: `pp_${randomUUID()}`,
    });
    expect(purchase.error).toBeNull();

    const cached = await client
      .from('profiles')
      .select('credit_balance')
      .eq('id', userId)
      .single();
    expect(cached.error).toBeNull();
    expect(cached.data!.credit_balance).toBe(5); // sync trigger updated the cache

    // Attempt to debit MORE than the balance -> enforce_credit_balance rejects.
    const overdraft = await admin
      .from('credits_ledger')
      .insert({ user_id: userId, delta: -10, reason: 'generation_debit' });
    expect(overdraft.error).not.toBeNull();
    expect(errText(overdraft.error)).toMatch(/insufficient_credits/);

    // Balance is unchanged and never went negative.
    const afterGuard = await admin
      .from('profiles')
      .select('credit_balance')
      .eq('id', userId)
      .single();
    expect(afterGuard.error).toBeNull();
    expect(afterGuard.data!.credit_balance).toBe(5);
    expect(afterGuard.data!.credit_balance).toBeGreaterThanOrEqual(0);

    // A within-balance debit succeeds (proves the guard isn't over-blocking).
    const validDebit = await admin
      .from('credits_ledger')
      .insert({ user_id: userId, delta: -5, reason: 'generation_debit' });
    expect(validDebit.error).toBeNull();

    const afterDebit = await admin
      .from('profiles')
      .select('credit_balance')
      .eq('id', userId)
      .single();
    expect(afterDebit.error).toBeNull();
    expect(afterDebit.data!.credit_balance).toBe(0);
  });
});
