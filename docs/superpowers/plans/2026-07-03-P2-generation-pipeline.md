# P2 — Generation Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A user with credits triggers a batch that atomically debits the ledger + inserts a `queued` job, publishes to Vercel Queue (idempotency = `job_id`), and a Fluid push worker parallel-fans-out OpenAI `gpt-image-2` `images.edit` (quality `low` preview / `medium`/`high` HD, NO `input_fidelity`), streams finished images to `generated/{uid}/`, and flips status `done` (or `failed` + auto-refund) with live Realtime progress on `job:{uid}`; free watermarked low-quality preview works pre-payment.

**Architecture:** Server action `startGeneration` validates with zod, resolves per-image credit cost, and calls one atomic Postgres RPC (`dispatch_generation_job`) that inserts the job and the `generation_debit` ledger row in a single transaction (the `BEFORE INSERT` balance guard rolls the whole thing back on insufficient credits), then publishes `{ jobId }` to the `generate` queue topic with `idempotencyKey = jobId`. The `queue/v2beta` push consumer at `/api/queue/generate` claims the job (compare-and-set `queued → processing`), runs `generateBatch` (parallel fan-out over `images.edit`, appending each finished output path via `append_job_output` RPC so the Realtime broadcast trigger streams progress on `job:{uid}`), then marks `done` or `failed` + `refundCredits`. Preview reuses the same dispatch+worker path with `is_preview=true`, `quality='low'`, `credits_cost=0`, and a `sharp` watermark overlay.

**Tech Stack:** Next.js 16.2.x (App Router, Node runtime) · React 19.2.x · TypeScript 5 · zod 4 · `@supabase/ssr` 0.12 / `@supabase/supabase-js` 2.110 · `openai` SDK (`images.edit`) · `@vercel/queue` (`queue/v2beta`) · `sharp` (watermark) · Supabase Realtime private broadcast · **vitest** (unit) + `pg` (migration integration) + `@testing-library/react` + `jsdom` (component).

## Global Constraints

- **Framework floors:** Next.js **16.2.x** (App Router, Turbopack, Node runtime for server code). React 19.2.x. Tailwind v4. zod v4. TypeScript 5.
- **AI SDK:** if the Vercel AI SDK is used it MUST be **v7** (`ai@7` + `@ai-sdk/gateway`); fallbacks `@ai-sdk/openai`, `@google/genai`. Primary generation path uses the **OpenAI SDK `images.edit`** directly (Gateway may not expose edit params).
- **Supabase auth model:** asymmetric JWT + new key format `sb_publishable_*` (client) / `sb_secret_*` (server). **Secret keys are server-only — never `NEXT_PUBLIC_`.** Use `getClaims()`/`getUser()`, never trust `getSession()` for authz.
- **@supabase/ssr cookies:** always use the `getAll`/`setAll` cookie interface (never the deprecated `get`/`set`/`remove`). Three clients: browser, server (RSC/actions/route handlers), middleware (session refresh).
- **Money integrity:** ALL credit/job/order writes happen **server-side with the secret key**. RLS grants **SELECT own only**; clients have **no INSERT/UPDATE/DELETE** on `credits_ledger`, `generation_jobs`, `orders`, `profiles`. Balance truth = `credits_ledger` (append-only); `profiles.credit_balance` is a trigger-maintained cache.
- **No inline generation.** Generation is always queue + async worker. `after()`/`waitUntil` are forbidden (no retry). Dispatch = atomic (ledger debit + job insert) in one transaction, then queue publish with idempotency key = `job_id`.
- **`gpt-image-2` has NO `input_fidelity` param** (M0: returns 400). Do not send it. Identity preserved by reference image alone.
- **Latency reality:** `gpt-image-2` edit is ~75–172s/image at default quality. Batches MUST parallel fan-out, previews MUST use `quality: 'low'`, and completed images stream as they finish. Worker `maxDuration` 300s (800s on Pro).
- **PayApp webhook:** must respond **HTTP 200 with body `SUCCESS`** (no 302 redirect). Grant idempotent on `mul_no`. Payment secrets server env only. Never grant from `returnurl`. *(P3 — not in P2.)*
- **i18n:** `ko` is the default locale, `en` available, i18n-ready structure (next-intl). Korea-first copy.
- **Privacy (PIPA):** uploaded faces = sensitive biometric data — explicit consent, age gate, retention limit, cross-border transfer (OpenAI/Google US) consent. AI-generated disclosure on all outputs; Gemini SynthID is non-removable.
- **Regions:** pin Supabase + Vercel to APAC.

---

## Notes, conventions & deferrals (read before Task 1)

**Testing stack (set up in Task 1, reused by all tasks):**
- **vitest** for all unit/lib tests. Config `vitest.config.ts` with `@/` → `src/` alias and per-file environment override (`// @vitest-environment jsdom` for the component test).
- Supabase-touching lib code (`credits.ts`, `generation.ts`, actions) is unit-tested with a **mocked admin/server client** (`tests/helpers/supabaseStub.ts`) so the suite runs with no Docker/DB.
- The **real** DB behaviors (atomic dispatch, balance guard, idempotency, array-append, realtime RLS) are covered by a **`pg` integration test against a local Supabase stack** (Task 2). That test **requires Docker + `npx supabase start`** and is explicitly marked; it is the authoritative proof of money-integrity invariants.

**Migration numbering:** P0 owns `0001_init_schema.sql`, P1 owns `0002_storage_buckets.sql`. **P2 owns `0003_generation_pipeline.sql`** (dispatch RPC + output-append RPC + Realtime private-channel RLS). The architecture-contract file map names the P4 seed migration `0003_seed_style_presets.sql`; because migrations must be strictly increasing and P2 is implemented before P4, **the P4 seed migration must be renumbered to the next free index (`0004_seed_style_presets.sql`) at P4 implementation time.** This is the only deviation from the contract file map and is a numbering-only change (no schema divergence).

**Prompt sourcing:** `generation_jobs` has no `prompt` column (canonical schema unchanged). The worker resolves the prompt from `style_presets.prompt_template` via `style_preset_id`; if no preset row exists yet (P4 seeds not applied), it falls back to a constant `FALLBACK_PROMPT`. Both `startGeneration` and `startPreview` therefore require a `stylePresetId`.

**Explicit deferrals (called out, not silent):**
- **Nano Banana (`nano_banana_pro`/`nano_banana_flash`) generation is deferred** (needs Google billing; M0 `limit: 0`). `gateway.ts` only implements the `GATEWAY_MODEL` id resolver; the AI-SDK-v7 Gateway *call* path is a stub for when Gateway exposes edit params / Google billing lands. The P2 worker generates **only** via OpenAI `gpt-image-2` direct. Passing a non-OpenAI model to the worker throws `unsupported_model` (fails the job → refunds).
- **TanStack Query polling fallback** for Realtime (spec §10) is deferred to P4 UI polish; P2 ships the Realtime broadcast + subscribe path.
- **Stranded-job reconciliation is deferred to P5 hardening (called out, not silent).** The atomic dispatch guarantees "no job without a debit"; it does *not* guarantee "no debit without processing." If `publishGenerationJob` throws *after* the RPC commits (rare: message may or may not have been enqueued), the job sits in `queued` with credits already debited and no worker runs — and the `idempotencyKey` does not help because a re-dispatch mints a new `jobId`. A naive "mark failed + refund" in the action would race a worker that *did* receive the message (double delivery of unwatermarked images + a refund), so the correct fix is a CAS-guarded reaper (`queued` older than N minutes → `failed` + refund) run by `pg_cron`/a cron route. This matches the spec §14 "Queues/Realtime 대안(pg_cron) 백업" risk mitigation and lands in **P5**, not P2.
- Env var validation (`src/lib/env.ts`) is owned by **P0** and per contract §5 already includes `OPENAI_API_KEY`, `AI_GATEWAY_API_KEY`, `QUEUE_CONSUMER_SECRET`. Tasks that read env import `{ env } from '@/lib/env'`; if a key is missing from P0's zod schema, add it there.

**Path alias:** `@/*` → `src/*` (Next `src` dir default; mirrored in `vitest.config.ts`).

---

### Task 1: Vitest infra + credit service (`credits.ts`)
**Files:**
- Create: `vitest.config.ts`
- Create: `tests/helpers/supabaseStub.ts`
- Create: `src/lib/credits.ts`
- Modify: `package.json` (add `test` script + dev/prod deps)
- Test: `tests/unit/credits.spec.ts`
**Interfaces:**
- Consumes: `createAdminClient()` from `src/lib/supabase/admin.ts` (P0); `LEDGER_REASON` from `src/lib/constants.ts` (P0); `LedgerReason` from `src/lib/types.ts` (P0).
- Produces: `debitCredits(input:{userId:string;amount:number;jobId:string;reason?:'generation_debit'}):Promise<{ledgerId:number}>`, `refundCredits(input:{userId:string;amount:number;jobId?:string;orderId?:string;reason:'refund'}):Promise<{ledgerId:number}>`, `grantPurchase(input:{userId:string;amount:number;orderId:string;providerPaymentId:string}):Promise<{granted:boolean}>`.

- [ ] **Step 1: Write the failing test** — install deps first: `npm i -D vitest @vitest/ui && npm i openai @vercel/queue sharp`. Create `vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  test: { environment: 'node', include: ['tests/**/*.spec.ts', 'tests/**/*.spec.tsx'], globals: true },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
});
```
Create `tests/helpers/supabaseStub.ts`:
```ts
import { vi } from 'vitest';

/** A thenable Supabase query-builder stub: every chained method returns the
 *  same proxy, and awaiting it (or a terminal .single/.maybeSingle) resolves
 *  to `result`. */
export function stubBuilder(result: unknown) {
  const p = Promise.resolve(result);
  const chain: any = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'then') return p.then.bind(p);
        if (prop === 'catch') return p.catch.bind(p);
        if (prop === 'finally') return p.finally.bind(p);
        return () => chain;
      },
    },
  );
  return chain;
}

/** Build a fake admin client. `from` maps table -> result; `rpc`/`storage`
 *  are overridable. */
export function fakeAdmin(opts: {
  from?: Record<string, unknown>;
  rpc?: (name: string, args: unknown) => Promise<unknown>;
  storage?: unknown;
} = {}) {
  return {
    from: vi.fn((table: string) => stubBuilder(opts.from?.[table] ?? { data: null, error: null })),
    rpc: vi.fn((name: string, args: unknown) =>
      opts.rpc ? opts.rpc(name, args) : Promise.resolve({ data: null, error: null }),
    ),
    storage: opts.storage ?? {},
  };
}
```
Create `tests/unit/credits.spec.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeAdmin } from '../helpers/supabaseStub';

const admin = fakeAdmin();
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => admin }));

import { debitCredits, refundCredits, grantPurchase } from '@/lib/credits';

beforeEach(() => vi.clearAllMocks());

describe('debitCredits', () => {
  it('inserts a negative generation_debit row and returns ledgerId', async () => {
    admin.from = vi.fn(() =>
      ({ insert: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: 42 }, error: null }) }) }) }) as any,
    );
    const res = await debitCredits({ userId: 'u1', amount: 3, jobId: 'j1' });
    expect(res).toEqual({ ledgerId: 42 });
  });

  it('throws insufficient_credits when the guard raises check_violation', async () => {
    admin.from = vi.fn(() =>
      ({ insert: () => ({ select: () => ({ single: () =>
        Promise.resolve({ data: null, error: { code: '23514', message: 'insufficient_credits: balance 0 + delta -3 < 0' } }) }) }) }) as any,
    );
    await expect(debitCredits({ userId: 'u1', amount: 3, jobId: 'j1' })).rejects.toThrow('insufficient_credits');
  });
});

describe('refundCredits', () => {
  it('inserts a positive refund row', async () => {
    admin.from = vi.fn(() =>
      ({ insert: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: 7 }, error: null }) }) }) }) as any,
    );
    const res = await refundCredits({ userId: 'u1', amount: 3, jobId: 'j1', reason: 'refund' });
    expect(res).toEqual({ ledgerId: 7 });
  });
});

describe('grantPurchase', () => {
  it('returns granted:false on unique violation (idempotent)', async () => {
    admin.from = vi.fn(() =>
      ({ insert: () => ({ select: () => ({ single: () =>
        Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } }) }) }) }) as any,
    );
    const res = await grantPurchase({ userId: 'u1', amount: 10, orderId: 'o1', providerPaymentId: 'mul_1' });
    expect(res).toEqual({ granted: false });
  });

  it('returns granted:true on fresh insert', async () => {
    admin.from = vi.fn(() =>
      ({ insert: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: 9 }, error: null }) }) }) }) as any,
    );
    const res = await grantPurchase({ userId: 'u1', amount: 10, orderId: 'o1', providerPaymentId: 'mul_2' });
    expect(res).toEqual({ granted: true });
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/unit/credits.spec.ts`  Expected: FAIL with "Cannot find module '@/lib/credits'".
- [ ] **Step 3: Write minimal implementation** — add `"test": "vitest"` to `package.json` `scripts`. Create `src/lib/credits.ts`:
```ts
import { createAdminClient } from '@/lib/supabase/admin';
import { LEDGER_REASON } from '@/lib/constants';

const PG_UNIQUE_VIOLATION = '23505';
// Balance guard raises with errcode = check_violation (23514).
const PG_CHECK_VIOLATION = '23514';

export async function debitCredits(input: {
  userId: string;
  amount: number;
  jobId: string;
  reason?: 'generation_debit';
}): Promise<{ ledgerId: number }> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('credits_ledger')
    .insert({
      user_id: input.userId,
      delta: -Math.abs(input.amount),
      reason: input.reason ?? LEDGER_REASON.GENERATION_DEBIT,
      job_id: input.jobId,
    })
    .select('id')
    .single();
  if (error) {
    if (error.code === PG_CHECK_VIOLATION || error.message?.includes('insufficient_credits')) {
      throw new Error('insufficient_credits');
    }
    throw new Error(`debit_failed: ${error.message}`);
  }
  return { ledgerId: data!.id as number };
}

export async function refundCredits(input: {
  userId: string;
  amount: number;
  jobId?: string;
  orderId?: string;
  reason: 'refund';
}): Promise<{ ledgerId: number }> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('credits_ledger')
    .insert({
      user_id: input.userId,
      delta: Math.abs(input.amount),
      reason: LEDGER_REASON.REFUND,
      job_id: input.jobId ?? null,
      order_id: input.orderId ?? null,
    })
    .select('id')
    .single();
  if (error) throw new Error(`refund_failed: ${error.message}`);
  return { ledgerId: data!.id as number };
}

export async function grantPurchase(input: {
  userId: string;
  amount: number;
  orderId: string;
  providerPaymentId: string;
}): Promise<{ granted: boolean }> {
  const admin = createAdminClient();
  const { error } = await admin
    .from('credits_ledger')
    .insert({
      user_id: input.userId,
      delta: Math.abs(input.amount),
      reason: LEDGER_REASON.PURCHASE,
      order_id: input.orderId,
      provider_payment_id: input.providerPaymentId,
    })
    .select('id')
    .single();
  if (error) {
    if (error.code === PG_UNIQUE_VIOLATION) return { granted: false }; // already granted
    throw new Error(`grant_failed: ${error.message}`);
  }
  return { granted: true };
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/unit/credits.spec.ts`  Expected: PASS (5 tests).
- [ ] **Step 5: Commit** — `git add vitest.config.ts tests/helpers/supabaseStub.ts tests/unit/credits.spec.ts src/lib/credits.ts package.json package-lock.json && git commit -m "P2: vitest infra + credit ledger service (debit/refund/grant)"`

---

### Task 2: Generation-pipeline migration (`0003_generation_pipeline.sql`) — atomic dispatch RPC, output-append RPC, Realtime private-channel RLS
**Files:**
- Create: `supabase/migrations/0003_generation_pipeline.sql`
- Test: `tests/integration/generation-pipeline.spec.ts` *(requires local Supabase — Docker)*
**Interfaces:**
- Consumes: `0001_init_schema.sql` tables/triggers (P0).
- Produces (Postgres): `public.dispatch_generation_job(p_user_id uuid, p_model text, p_quality text, p_style_preset_id uuid, p_aspect_ratio text, p_image_count int, p_source_object_paths text[], p_credits_cost int, p_is_preview boolean) returns uuid`; `public.append_job_output(p_job_id uuid, p_path text) returns void`; RLS policy `job_topic_read_own` on `realtime.messages`.

- [ ] **Step 1: Write the failing test** — install driver: `npm i -D pg @types/pg`. Create `tests/integration/generation-pipeline.spec.ts`:
```ts
// Integration test — REQUIRES a running local Supabase stack:
//   npx supabase start   (Docker)
//   npx supabase db reset --local   (applies migrations 0001..0003)
// Connection defaults to the local db; override with SUPABASE_DB_URL.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';

const URL = process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
let db: Client;
let userId: string;

beforeAll(async () => {
  db = new Client({ connectionString: URL });
  await db.connect();
  const u = await db.query(
    `insert into auth.users (id, instance_id, aud, role, email)
     values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
             'p2-' || gen_random_uuid() || '@test.local') returning id`,
  );
  userId = u.rows[0].id; // profiles row auto-created by on_auth_user_created trigger
  // Seed a purchase of 10 credits (server-side insert; RLS bypassed by superuser).
  await db.query(
    `insert into public.credits_ledger (user_id, delta, reason) values ($1, 10, 'purchase')`,
    [userId],
  );
});

afterAll(async () => {
  await db.query(`delete from auth.users where id = $1`, [userId]);
  await db.end();
});

describe('dispatch_generation_job', () => {
  it('atomically inserts job + debit and decrements balance', async () => {
    const r = await db.query(
      `select public.dispatch_generation_job($1,'gpt_image_2','medium',null,'1:1',1,'{a/1.png}'::text[],3,false) as job_id`,
      [userId],
    );
    const jobId = r.rows[0].job_id;
    expect(jobId).toBeTruthy();
    const bal = await db.query(`select credit_balance from public.profiles where id=$1`, [userId]);
    expect(bal.rows[0].credit_balance).toBe(7); // 10 - 3
    const led = await db.query(
      `select delta, reason, job_id from public.credits_ledger where job_id=$1`,
      [jobId],
    );
    expect(led.rows[0]).toMatchObject({ delta: -3, reason: 'generation_debit' });
  });

  it('rolls back the whole dispatch when the balance guard rejects', async () => {
    const before = await db.query(`select count(*)::int c from public.generation_jobs where user_id=$1`, [userId]);
    await expect(
      db.query(
        `select public.dispatch_generation_job($1,'gpt_image_2','high',null,'1:1',1,'{}'::text[],100,false)`,
        [userId],
      ),
    ).rejects.toThrow(/insufficient_credits/);
    const after = await db.query(`select count(*)::int c from public.generation_jobs where user_id=$1`, [userId]);
    expect(after.rows[0].c).toBe(before.rows[0].c); // no orphan job
  });

  it('skips the ledger debit for a free preview (credits_cost=0)', async () => {
    const balBefore = (await db.query(`select credit_balance from public.profiles where id=$1`, [userId])).rows[0].credit_balance;
    const r = await db.query(
      `select public.dispatch_generation_job($1,'gpt_image_2','low',null,'1:1',3,'{}'::text[],0,true) as job_id`,
      [userId],
    );
    const jobId = r.rows[0].job_id;
    const led = await db.query(`select count(*)::int c from public.credits_ledger where job_id=$1`, [jobId]);
    expect(led.rows[0].c).toBe(0);
    const balAfter = (await db.query(`select credit_balance from public.profiles where id=$1`, [userId])).rows[0].credit_balance;
    expect(balAfter).toBe(balBefore);
    const j = await db.query(`select is_preview, status from public.generation_jobs where id=$1`, [jobId]);
    expect(j.rows[0]).toMatchObject({ is_preview: true, status: 'queued' });
  });
});

describe('append_job_output', () => {
  it('appends output paths to the job array', async () => {
    const r = await db.query(
      `select public.dispatch_generation_job($1,'gpt_image_2','low',null,'1:1',2,'{}'::text[],0,true) as job_id`,
      [userId],
    );
    const jobId = r.rows[0].job_id;
    await db.query(`select public.append_job_output($1,$2)`, [jobId, `${userId}/${jobId}/0.png`]);
    await db.query(`select public.append_job_output($1,$2)`, [jobId, `${userId}/${jobId}/1.png`]);
    const j = await db.query(`select output_object_paths from public.generation_jobs where id=$1`, [jobId]);
    expect(j.rows[0].output_object_paths).toHaveLength(2);
  });
});

describe('realtime private-channel RLS', () => {
  it('creates policy job_topic_read_own on realtime.messages', async () => {
    const p = await db.query(
      `select 1 from pg_policies where schemaname='realtime' and tablename='messages' and policyname='job_topic_read_own'`,
    );
    expect(p.rowCount).toBe(1);
  });
});

describe('function grants (server key path)', () => {
  it('grants EXECUTE on the dispatch RPC to service_role', async () => {
    // The server calls this RPC as service_role (sb_secret_ key) via PostgREST.
    // Revoking from PUBLIC without re-granting would break it in prod; this
    // superuser-run test would not otherwise catch it, so assert the ACL.
    const r = await db.query(
      `select has_function_privilege('service_role',
         'public.dispatch_generation_job(uuid,text,text,uuid,text,int,text[],int,boolean)', 'execute') as ok`,
    );
    expect(r.rows[0].ok).toBe(true);
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run (Docker up): `npx supabase start && npx supabase db reset --local && npx vitest run tests/integration/generation-pipeline.spec.ts`  Expected: FAIL with `function public.dispatch_generation_job(...) does not exist`.
- [ ] **Step 3: Write minimal implementation** — Create `supabase/migrations/0003_generation_pipeline.sql`:
```sql
-- =====================================================================
-- 0003_generation_pipeline.sql — P2
-- Atomic dispatch RPC (job insert + ledger debit in one txn),
-- incremental output-append RPC (fires the broadcast trigger per image),
-- and Realtime private-channel RLS for the job:{uid} topic.
-- All functions are SECURITY DEFINER and callable only by the server
-- (secret key / service_role); execute is revoked from public/anon/authenticated
-- and re-granted explicitly to service_role (the sb_secret_ key's PostgREST role).
-- =====================================================================

-- ---------- atomic dispatch: job insert + (conditional) credit debit ----------
create or replace function public.dispatch_generation_job(
  p_user_id           uuid,
  p_model             text,
  p_quality           text,
  p_style_preset_id   uuid,
  p_aspect_ratio      text,
  p_image_count       int,
  p_source_object_paths text[],
  p_credits_cost      int,
  p_is_preview        boolean
)
returns uuid
language plpgsql
security definer set search_path = ''
as $$
declare
  v_job_id uuid;
begin
  insert into public.generation_jobs (
    user_id, status, model, quality, style_preset_id, aspect_ratio,
    image_count, source_object_paths, credits_cost, is_preview
  ) values (
    p_user_id, 'queued', p_model, p_quality, p_style_preset_id, p_aspect_ratio,
    p_image_count, coalesce(p_source_object_paths, '{}'), p_credits_cost, p_is_preview
  )
  returning id into v_job_id;

  -- Debit only for paid jobs. The BEFORE INSERT balance guard raises
  -- 'insufficient_credits' (check_violation) which aborts the whole function,
  -- rolling back the job insert too => atomic dispatch.
  if p_credits_cost > 0 then
    insert into public.credits_ledger (user_id, delta, reason, job_id)
    values (p_user_id, -p_credits_cost, 'generation_debit', v_job_id);
  end if;

  return v_job_id;
end;
$$;

revoke all on function public.dispatch_generation_job(uuid,text,text,uuid,text,int,text[],int,boolean) from public;
revoke all on function public.dispatch_generation_job(uuid,text,text,uuid,text,int,text[],int,boolean) from anon, authenticated;
-- The server calls this RPC through PostgREST as `service_role` (sb_secret_ key).
-- `service_role` only holds EXECUTE via the default PUBLIC grant, so the revokes
-- above strip it too — re-grant explicitly or the server RPC fails permission_denied.
grant execute on function public.dispatch_generation_job(uuid,text,text,uuid,text,int,text[],int,boolean) to service_role;

-- ---------- incremental output append (race-safe array_append) ----------
create or replace function public.append_job_output(p_job_id uuid, p_path text)
returns void
language sql
security definer set search_path = ''
as $$
  update public.generation_jobs
  set output_object_paths = array_append(output_object_paths, p_path)
  where id = p_job_id;
$$;

revoke all on function public.append_job_output(uuid, text) from public;
revoke all on function public.append_job_output(uuid, text) from anon, authenticated;
grant execute on function public.append_job_output(uuid, text) to service_role;

-- ---------- Realtime private-channel authorization ----------
-- The broadcast_generation_job trigger (0001) publishes to topic 'job:<uid>'.
-- Restrict each authenticated user to SELECT (subscribe to) only their own topic.
create policy "job_topic_read_own"
on realtime.messages
for select
to authenticated
using (
  realtime.messages.extension = 'broadcast'
  and split_part(realtime.topic(), ':', 2) = (select auth.uid())::text
);
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx supabase db reset --local && npx vitest run tests/integration/generation-pipeline.spec.ts`  Expected: PASS (6 tests). *(If `auth.users` insert errors on a NOT NULL column in your local GoTrue version, add the missing column to the seed insert — e.g. `encrypted_password ''`.)*
- [ ] **Step 5: Commit** — `git add supabase/migrations/0003_generation_pipeline.sql tests/integration/generation-pipeline.spec.ts package.json package-lock.json && git commit -m "P2: 0003 migration — atomic dispatch RPC, output-append RPC, realtime private-channel RLS"`

---

### Task 3: OpenAI `images.edit` wrapper (`ai/openai.ts`)
**Files:**
- Create: `src/lib/ai/openai.ts`
- Test: `tests/unit/openai.spec.ts`
**Interfaces:**
- Consumes: `env.OPENAI_API_KEY` (P0 `src/lib/env.ts`); `AspectRatio`, `Quality` from `src/lib/types.ts`.
- Produces: `sizeForAspectRatio(ar:AspectRatio):'1024x1024'|'1024x1536'`; `editSingleImage(params:{imageBuffers:Buffer[];prompt:string;size:'1024x1024'|'1024x1536';quality:Quality}):Promise<Buffer>`.

- [ ] **Step 1: Write the failing test** — Create `tests/unit/openai.spec.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const editMock = vi.fn();
const toFileMock = vi.fn(async (b: Buffer, name: string) => ({ name, b }));
vi.mock('openai', () => ({
  default: class {
    images = { edit: editMock };
  },
  toFile: (...a: any[]) => (toFileMock as any)(...a),
}));
vi.mock('@/lib/env', () => ({ env: { OPENAI_API_KEY: 'sk-test' } }));

import { editSingleImage, sizeForAspectRatio } from '@/lib/ai/openai';

beforeEach(() => vi.clearAllMocks());

describe('sizeForAspectRatio', () => {
  it('maps 1:1 -> 1024x1024 and 4:5 -> 1024x1536', () => {
    expect(sizeForAspectRatio('1:1')).toBe('1024x1024');
    expect(sizeForAspectRatio('4:5')).toBe('1024x1536');
  });
});

describe('editSingleImage', () => {
  it('calls images.edit with gpt-image-2, NO input_fidelity, and decodes b64', async () => {
    editMock.mockResolvedValue({ data: [{ b64_json: Buffer.from('hello').toString('base64') }] });
    const out = await editSingleImage({
      imageBuffers: [Buffer.from('selfie')],
      prompt: 'trendy sns profile',
      size: '1024x1536',
      quality: 'low',
    });
    expect(out.toString()).toBe('hello');
    const args = editMock.mock.calls[0][0];
    expect(args.model).toBe('gpt-image-2');
    expect(args.size).toBe('1024x1536');
    expect(args.quality).toBe('low');
    expect(args.n).toBe(1);
    expect('input_fidelity' in args).toBe(false); // M0: gpt-image-2 returns 400 for it
  });

  it('throws when the API returns no image', async () => {
    editMock.mockResolvedValue({ data: [] });
    await expect(
      editSingleImage({ imageBuffers: [Buffer.from('x')], prompt: 'p', size: '1024x1024', quality: 'medium' }),
    ).rejects.toThrow('openai_no_image');
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/unit/openai.spec.ts`  Expected: FAIL with "Cannot find module '@/lib/ai/openai'".
- [ ] **Step 3: Write minimal implementation** — Create `src/lib/ai/openai.ts`:
```ts
import OpenAI, { toFile } from 'openai';
import { env } from '@/lib/env';
import type { AspectRatio, Quality } from '@/lib/types';

let _client: OpenAI | null = null;
function client(): OpenAI {
  if (!_client) _client = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  return _client;
}

export function sizeForAspectRatio(ar: AspectRatio): '1024x1024' | '1024x1536' {
  return ar === '4:5' ? '1024x1536' : '1024x1024';
}

/** One gpt-image-2 edit. NO `input_fidelity` (M0: 400). Identity is preserved
 *  by the reference selfie(s) alone. Returns a decoded PNG buffer. */
export async function editSingleImage(params: {
  imageBuffers: Buffer[];
  prompt: string;
  size: '1024x1024' | '1024x1536';
  quality: Quality;
}): Promise<Buffer> {
  const image = await Promise.all(
    params.imageBuffers.map((b, i) => toFile(b, `selfie-${i}.png`, { type: 'image/png' })),
  );
  const res = await client().images.edit({
    model: 'gpt-image-2',
    image,
    prompt: params.prompt,
    size: params.size,
    quality: params.quality,
    n: 1,
  });
  const b64 = res.data?.[0]?.b64_json;
  if (!b64) throw new Error('openai_no_image');
  return Buffer.from(b64, 'base64');
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/unit/openai.spec.ts`  Expected: PASS (4 tests).
- [ ] **Step 5: Commit** — `git add src/lib/ai/openai.ts tests/unit/openai.spec.ts && git commit -m "P2: OpenAI images.edit wrapper (gpt-image-2, no input_fidelity)"`

---

### Task 4: AI Gateway model resolver (`ai/gateway.ts`)
**Files:**
- Create: `src/lib/ai/gateway.ts`
- Test: `tests/unit/gateway.spec.ts`
**Interfaces:**
- Consumes: `GATEWAY_MODEL` from `src/lib/constants.ts`; `ModelId` from `src/lib/types.ts`.
- Produces: `resolveGatewayModel(modelId:ModelId):string`; `isOpenAiModel(modelId:ModelId):boolean`.

- [ ] **Step 1: Write the failing test** — Create `tests/unit/gateway.spec.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { resolveGatewayModel, isOpenAiModel } from '@/lib/ai/gateway';

describe('resolveGatewayModel', () => {
  it('maps DB model ids to AI Gateway ids', () => {
    expect(resolveGatewayModel('gpt_image_2')).toBe('openai/gpt-image-2');
    expect(resolveGatewayModel('nano_banana_pro')).toBe('google/gemini-3-pro-image');
    expect(resolveGatewayModel('nano_banana_flash')).toBe('google/gemini-3.1-flash-image');
  });
  it('throws on an unknown model id', () => {
    expect(() => resolveGatewayModel('bogus' as any)).toThrow('unknown_model');
  });
});

describe('isOpenAiModel', () => {
  it('is true only for gpt_image_2 (the P2 supported generation path)', () => {
    expect(isOpenAiModel('gpt_image_2')).toBe(true);
    expect(isOpenAiModel('nano_banana_pro')).toBe(false);
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/unit/gateway.spec.ts`  Expected: FAIL with "Cannot find module '@/lib/ai/gateway'".
- [ ] **Step 3: Write minimal implementation** — Create `src/lib/ai/gateway.ts`:
```ts
import { GATEWAY_MODEL, MODEL_ID } from '@/lib/constants';
import type { ModelId } from '@/lib/types';

/** DB model id -> Vercel AI Gateway id. The Gateway CALL path (AI SDK v7) is a
 *  deferred fallback — P2's worker generates via the OpenAI SDK directly (see
 *  ai/openai.ts). Nano Banana is deferred until Google billing is enabled. */
export function resolveGatewayModel(modelId: ModelId): string {
  const g = (GATEWAY_MODEL as Record<string, string>)[modelId];
  if (!g) throw new Error(`unknown_model:${modelId}`);
  return g;
}

export function isOpenAiModel(modelId: ModelId): boolean {
  return modelId === MODEL_ID.GPT_IMAGE_2;
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/unit/gateway.spec.ts`  Expected: PASS (3 tests).
- [ ] **Step 5: Commit** — `git add src/lib/ai/gateway.ts tests/unit/gateway.spec.ts && git commit -m "P2: AI Gateway model resolver (fallback path)"`

---

### Task 5: Preview watermark (`preview.ts`)
**Files:**
- Create: `src/lib/preview.ts`
- Test: `tests/unit/preview.spec.ts`
**Interfaces:**
- Consumes: `sharp`.
- Produces: `watermarkImage(input:Buffer, text?:string):Promise<Buffer>`.

- [ ] **Step 1: Write the failing test** — Create `tests/unit/preview.spec.ts`:
```ts
import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { watermarkImage } from '@/lib/preview';

describe('watermarkImage', () => {
  it('returns a valid PNG of the same dimensions, visibly modified', async () => {
    const base = await sharp({
      create: { width: 256, height: 320, channels: 3, background: { r: 20, g: 20, b: 20 } },
    })
      .png()
      .toBuffer();

    const out = await watermarkImage(base, 'AI · PREVIEW');

    // PNG magic bytes
    expect(out.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(256);
    expect(meta.height).toBe(320);
    expect(out.equals(base)).toBe(false); // overlay changed pixels
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/unit/preview.spec.ts`  Expected: FAIL with "Cannot find module '@/lib/preview'".
- [ ] **Step 3: Write minimal implementation** — Create `src/lib/preview.ts`:
```ts
import sharp from 'sharp';

/** Overlay a diagonal AI-generated / preview watermark. Used for free
 *  pre-payment previews (PIPA/AI-disclosure requirement). */
export async function watermarkImage(input: Buffer, text = 'AI · PREVIEW'): Promise<Buffer> {
  const img = sharp(input);
  const meta = await img.metadata();
  const w = meta.width ?? 1024;
  const h = meta.height ?? 1024;
  const fontSize = Math.max(16, Math.round(w / 12));
  const svg = Buffer.from(
    `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
       <text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle"
             font-family="sans-serif" font-weight="700" font-size="${fontSize}"
             fill="rgba(255,255,255,0.45)"
             transform="rotate(-30 ${w / 2} ${h / 2})">${text}</text>
     </svg>`,
  );
  return img.composite([{ input: svg, blend: 'over' }]).png().toBuffer();
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/unit/preview.spec.ts`  Expected: PASS (1 test).
- [ ] **Step 5: Commit** — `git add src/lib/preview.ts tests/unit/preview.spec.ts && git commit -m "P2: preview watermark overlay (sharp)"`

---

### Task 6: Generation service + worker orchestration (`generation.ts`)
**Files:**
- Create: `src/lib/generation.ts`
- Test: `tests/unit/generation.spec.ts`
**Interfaces:**
- Consumes: `editSingleImage`, `sizeForAspectRatio` (Task 3); `isOpenAiModel` (Task 4); `watermarkImage` (Task 5); `refundCredits` (Task 1); `createAdminClient` (P0); `BUCKET` (P0 constants); `GenerateBatchInput`, `GenerateBatchResult`, `GenerationJob` types.
- Produces: `generateBatch(input:GenerateBatchInput):Promise<GenerateBatchResult>`; `processGenerationJob(jobId:string):Promise<void>` (worker orchestration used by the queue route).

- [ ] **Step 1: Write the failing test** — Create `tests/unit/generation.spec.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const editSingleImage = vi.fn();
const watermarkImage = vi.fn(async (b: Buffer) => Buffer.concat([b, Buffer.from('WM')]));
const refundCredits = vi.fn(async () => ({ ledgerId: 1 }));

vi.mock('@/lib/ai/openai', () => ({
  editSingleImage: (...a: any[]) => editSingleImage(...a),
  sizeForAspectRatio: (ar: string) => (ar === '4:5' ? '1024x1536' : '1024x1024'),
}));
vi.mock('@/lib/ai/gateway', () => ({ isOpenAiModel: (m: string) => m === 'gpt_image_2' }));
vi.mock('@/lib/preview', () => ({ watermarkImage: (...a: any[]) => watermarkImage(...a) }));
vi.mock('@/lib/credits', () => ({ refundCredits: (...a: any[]) => refundCredits(...a) }));

// Admin storage + rpc + from mocks.
const uploaded: string[] = [];
const appended: string[] = [];
const jobUpdates: any[] = [];
let claimResult: any;
const admin = {
  storage: {
    from: vi.fn(() => ({
      download: vi.fn(async () => ({ data: { arrayBuffer: async () => new TextEncoder().encode('src').buffer }, error: null })),
      upload: vi.fn(async (path: string) => {
        uploaded.push(path);
        return { error: null };
      }),
    })),
  },
  rpc: vi.fn(async (name: string, args: any) => {
    if (name === 'append_job_output') appended.push(args.p_path);
    return { data: null, error: null };
  }),
  from: vi.fn((table: string) => {
    if (table === 'style_presets') {
      return { select: () => ({ eq: () => ({ single: async () => ({ data: { prompt_template: 'PROMPT' }, error: null }) }) }) };
    }
    // generation_jobs: a chainable thenable builder so BOTH the two-`.eq`
    // CAS claim (`.eq('id').eq('status').select().maybeSingle()`) and the bare
    // terminal update (`.update().eq('id')` then awaited) work off one object.
    return {
      update: (patch: any) => {
        const builder: any = { _id: undefined };
        builder.eq = (col: string, val: any) => {
          if (col === 'id') builder._id = val;
          return builder; // keep chaining (.eq('status'), .select(), …)
        };
        builder.select = () => builder;
        builder.maybeSingle = async () => claimResult; // CAS claim result
        // Awaiting a terminal `.update(...).eq('id', ...)` (done/failed writes)
        // records the patch; the CAS path resolves via maybeSingle instead.
        builder.then = (onF: any, onR: any) => {
          jobUpdates.push({ patch, val: builder._id });
          return Promise.resolve({ data: null, error: null }).then(onF, onR);
        };
        return builder;
      },
    };
  }),
};
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => admin }));

import { generateBatch, processGenerationJob } from '@/lib/generation';

beforeEach(() => {
  vi.clearAllMocks();
  uploaded.length = 0;
  appended.length = 0;
  jobUpdates.length = 0;
});

describe('generateBatch', () => {
  it('parallel fan-out, uploads N images, appends each output path', async () => {
    editSingleImage.mockResolvedValue(Buffer.from('img'));
    const res = await generateBatch({
      jobId: 'j1', userId: 'u1', model: 'gpt_image_2', quality: 'medium', aspectRatio: '1:1',
      imageCount: 3, sourceObjectPaths: ['u1/a.png'], promptTemplate: 'p', isPreview: false,
    });
    expect(res.status).toBe('done');
    expect(res.outputObjectPaths).toHaveLength(3);
    expect(uploaded).toHaveLength(3);
    expect(appended).toHaveLength(3);
    expect(watermarkImage).not.toHaveBeenCalled(); // not a preview
  });

  it('watermarks every image when isPreview', async () => {
    editSingleImage.mockResolvedValue(Buffer.from('img'));
    await generateBatch({
      jobId: 'j2', userId: 'u1', model: 'gpt_image_2', quality: 'low', aspectRatio: '4:5',
      imageCount: 2, sourceObjectPaths: ['u1/a.png'], promptTemplate: 'p', isPreview: true,
    });
    expect(watermarkImage).toHaveBeenCalledTimes(2);
  });

  it('returns failed when every image errors', async () => {
    editSingleImage.mockRejectedValue(new Error('boom'));
    const res = await generateBatch({
      jobId: 'j3', userId: 'u1', model: 'gpt_image_2', quality: 'medium', aspectRatio: '1:1',
      imageCount: 2, sourceObjectPaths: ['u1/a.png'], promptTemplate: 'p', isPreview: false,
    });
    expect(res.status).toBe('failed');
    expect(res.outputObjectPaths).toHaveLength(0);
  });

  it('rejects a non-OpenAI model (deferred) as failed', async () => {
    const res = await generateBatch({
      jobId: 'j4', userId: 'u1', model: 'nano_banana_pro', quality: 'medium', aspectRatio: '1:1',
      imageCount: 1, sourceObjectPaths: ['u1/a.png'], promptTemplate: 'p', isPreview: false,
    });
    expect(res.status).toBe('failed');
    expect(res.error).toContain('unsupported_model');
  });
});

describe('processGenerationJob', () => {
  it('no-ops when the job is not claimable (already processing)', async () => {
    claimResult = { data: null, error: null }; // CAS matched 0 rows
    await processGenerationJob('j1');
    expect(editSingleImage).not.toHaveBeenCalled();
  });

  it('claims -> generates -> marks done', async () => {
    claimResult = {
      data: {
        id: 'j1', user_id: 'u1', status: 'processing', model: 'gpt_image_2', quality: 'medium',
        style_preset_id: 'preset-1', aspect_ratio: '1:1', image_count: 1, source_object_paths: ['u1/a.png'],
        output_object_paths: [], credits_cost: 1, is_preview: false, error: null,
        created_at: 't', started_at: 't', completed_at: null,
      },
      error: null,
    };
    editSingleImage.mockResolvedValue(Buffer.from('img'));
    await processGenerationJob('j1');
    const done = jobUpdates.find((u) => u.patch.status === 'done');
    expect(done).toBeTruthy();
    expect(done.patch.output_object_paths).toHaveLength(1);
    expect(refundCredits).not.toHaveBeenCalled();
  });

  it('marks failed + refunds a paid job when generation fails', async () => {
    claimResult = {
      data: {
        id: 'j5', user_id: 'u1', status: 'processing', model: 'gpt_image_2', quality: 'high',
        style_preset_id: 'preset-1', aspect_ratio: '1:1', image_count: 1, source_object_paths: ['u1/a.png'],
        output_object_paths: [], credits_cost: 3, is_preview: false, error: null,
        created_at: 't', started_at: 't', completed_at: null,
      },
      error: null,
    };
    editSingleImage.mockRejectedValue(new Error('boom'));
    await processGenerationJob('j5');
    expect(jobUpdates.find((u) => u.patch.status === 'failed')).toBeTruthy();
    expect(refundCredits).toHaveBeenCalledWith({ userId: 'u1', amount: 3, jobId: 'j5', reason: 'refund' });
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/unit/generation.spec.ts`  Expected: FAIL with "Cannot find module '@/lib/generation'".
- [ ] **Step 3: Write minimal implementation** — Create `src/lib/generation.ts`:
```ts
import { createAdminClient } from '@/lib/supabase/admin';
import { editSingleImage, sizeForAspectRatio } from '@/lib/ai/openai';
import { isOpenAiModel } from '@/lib/ai/gateway';
import { watermarkImage } from '@/lib/preview';
import { refundCredits } from '@/lib/credits';
import { BUCKET } from '@/lib/constants';
import type { GenerateBatchInput, GenerateBatchResult, GenerationJob } from '@/lib/types';

const FALLBACK_PROMPT =
  'A polished, stylized professional profile portrait of the person in the reference photo. Preserve their identity.';

function mapJobRow(r: any): GenerationJob {
  return {
    id: r.id, userId: r.user_id, status: r.status, model: r.model, quality: r.quality,
    stylePresetId: r.style_preset_id, aspectRatio: r.aspect_ratio, imageCount: r.image_count,
    sourceObjectPaths: r.source_object_paths ?? [], outputObjectPaths: r.output_object_paths ?? [],
    creditsCost: r.credits_cost, isPreview: r.is_preview, error: r.error,
    createdAt: r.created_at, startedAt: r.started_at, completedAt: r.completed_at,
  };
}

/** Parallel fan-out over imageCount using OpenAI images.edit. Streams each
 *  finished image to generated/{uid}/ and appends its path (append_job_output
 *  RPC fires the Realtime broadcast per image). */
export async function generateBatch(input: GenerateBatchInput): Promise<GenerateBatchResult> {
  if (!isOpenAiModel(input.model)) {
    return { outputObjectPaths: [], status: 'failed', error: `unsupported_model:${input.model}` };
  }
  const admin = createAdminClient();

  const sourceBuffers = await Promise.all(
    input.sourceObjectPaths.map(async (p) => {
      const { data, error } = await admin.storage.from(BUCKET.USER_UPLOADS).download(p);
      if (error || !data) throw new Error(`source_download_failed:${p}`);
      return Buffer.from(await data.arrayBuffer());
    }),
  );

  const size = sizeForAspectRatio(input.aspectRatio);

  const tasks = Array.from({ length: input.imageCount }, (_, i) => i).map(async (i) => {
    const raw = await editSingleImage({
      imageBuffers: sourceBuffers,
      prompt: input.promptTemplate,
      size,
      quality: input.quality,
    });
    const finalBuf = input.isPreview ? await watermarkImage(raw) : raw;
    const objectPath = `${input.userId}/${input.jobId}/${i}.png`;
    const { error } = await admin.storage
      .from(BUCKET.GENERATED)
      .upload(objectPath, finalBuf, { contentType: 'image/png', upsert: true });
    if (error) throw new Error(`upload_failed:${objectPath}`);
    // Stream progress: append path -> broadcast trigger fires on the job:{uid} topic.
    await admin.rpc('append_job_output', { p_job_id: input.jobId, p_path: objectPath });
    return objectPath;
  });

  const settled = await Promise.allSettled(tasks);
  const outputObjectPaths = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));

  if (outputObjectPaths.length === 0) {
    return { outputObjectPaths: [], status: 'failed', error: 'all_images_failed' };
  }
  return { outputObjectPaths, status: 'done' };
}

/** Queue-worker orchestration: idempotent CAS claim -> generate -> done/failed(+refund). */
export async function processGenerationJob(jobId: string): Promise<void> {
  const admin = createAdminClient();

  // Compare-and-set queued -> processing. If 0 rows match, someone else has it.
  const { data: claimed } = await admin
    .from('generation_jobs')
    .update({ status: 'processing', started_at: new Date().toISOString() })
    .eq('id', jobId)
    .eq('status', 'queued')
    .select()
    .maybeSingle();
  if (!claimed) return;

  const job = mapJobRow(claimed);

  // Resolve prompt from the style preset (fallback if not seeded yet).
  let promptTemplate = FALLBACK_PROMPT;
  if (job.stylePresetId) {
    const { data: preset } = await admin
      .from('style_presets')
      .select('prompt_template')
      .eq('id', job.stylePresetId)
      .single();
    if (preset?.prompt_template) promptTemplate = preset.prompt_template as string;
  }

  try {
    const result = await generateBatch({
      jobId: job.id,
      userId: job.userId,
      model: job.model,
      quality: job.quality,
      aspectRatio: job.aspectRatio ?? '1:1',
      imageCount: job.imageCount,
      sourceObjectPaths: job.sourceObjectPaths,
      promptTemplate,
      isPreview: job.isPreview,
    });

    if (result.status === 'done') {
      await admin
        .from('generation_jobs')
        .update({
          status: 'done',
          output_object_paths: result.outputObjectPaths,
          completed_at: new Date().toISOString(),
        })
        .eq('id', job.id);
      return;
    }
    await failJob(admin, job, result.error ?? 'generation_failed');
  } catch (e) {
    await failJob(admin, job, e instanceof Error ? e.message : 'worker_error');
  }
}

async function failJob(admin: ReturnType<typeof createAdminClient>, job: GenerationJob, error: string) {
  await admin
    .from('generation_jobs')
    .update({ status: 'failed', error, completed_at: new Date().toISOString() })
    .eq('id', job.id);
  if (!job.isPreview && job.creditsCost > 0) {
    await refundCredits({ userId: job.userId, amount: job.creditsCost, jobId: job.id, reason: 'refund' });
  }
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/unit/generation.spec.ts`  Expected: PASS (7 tests).
- [ ] **Step 5: Commit** — `git add src/lib/generation.ts tests/unit/generation.spec.ts && git commit -m "P2: generateBatch fan-out + streaming + worker orchestration (done/failed+refund)"`

---

### Task 7: Vercel Queue publish helper (`queue.ts`)
**Files:**
- Create: `src/lib/queue.ts`
- Test: `tests/unit/queue.spec.ts`
**Interfaces:**
- Consumes: `send` from `@vercel/queue`; `env.QUEUE_CONSUMER_SECRET`.
- Produces: `QUEUE_TOPIC = { GENERATE: 'generate' }`; `publishGenerationJob(jobId:string):Promise<{messageId:string}>`.

- [ ] **Step 1: Write the failing test** — Create `tests/unit/queue.spec.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const sendMock = vi.fn(async () => ({ messageId: 'msg_1' }));
vi.mock('@vercel/queue', () => ({ send: (...a: any[]) => sendMock(...a) }));
vi.mock('@/lib/env', () => ({ env: { QUEUE_CONSUMER_SECRET: 'shhh' } }));

import { publishGenerationJob, QUEUE_TOPIC } from '@/lib/queue';

beforeEach(() => vi.clearAllMocks());

describe('publishGenerationJob', () => {
  it('publishes {jobId} to the generate topic with idempotencyKey = jobId', async () => {
    const res = await publishGenerationJob('job-123');
    expect(res).toEqual({ messageId: 'msg_1' });
    const [topic, payload, opts] = sendMock.mock.calls[0];
    expect(topic).toBe(QUEUE_TOPIC.GENERATE);
    expect(payload).toEqual({ jobId: 'job-123' });
    expect(opts.idempotencyKey).toBe('job-123');
    expect(opts.headers['x-queue-secret']).toBe('shhh');
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/unit/queue.spec.ts`  Expected: FAIL with "Cannot find module '@/lib/queue'".
- [ ] **Step 3: Write minimal implementation** — Create `src/lib/queue.ts`:
```ts
import { send } from '@vercel/queue';
import { env } from '@/lib/env';

export const QUEUE_TOPIC = { GENERATE: 'generate' } as const;

/** Publish a generation job to the `generate` topic. Idempotency key = job_id
 *  so a retried dispatch never enqueues the same job twice. Also carries a
 *  shared secret header (defense-in-depth alongside Vercel's callback auth). */
export async function publishGenerationJob(jobId: string): Promise<{ messageId: string }> {
  return send(
    QUEUE_TOPIC.GENERATE,
    { jobId },
    { idempotencyKey: jobId, headers: { 'x-queue-secret': env.QUEUE_CONSUMER_SECRET } },
  );
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/unit/queue.spec.ts`  Expected: PASS (1 test).
- [ ] **Step 5: Commit** — `git add src/lib/queue.ts tests/unit/queue.spec.ts && git commit -m "P2: Vercel Queue publish helper (idempotency=job_id)"`

---

### Task 8: Dispatch server action (`actions/generate.ts`)
**Files:**
- Create: `src/app/actions/generate.ts`
- Test: `tests/unit/generate-action.spec.ts`
**Interfaces:**
- Consumes: `createClient` (P0 server client, `getClaims`); `createAdminClient` (P0); `publishGenerationJob` (Task 7); `CREDIT_COST` (P0 constants).
- Produces: `startGeneration(input:unknown):Promise<{ok:true;jobId:string}|{ok:false;error:string}>`.

- [ ] **Step 1: Write the failing test** — Create `tests/unit/generate-action.spec.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const getClaims = vi.fn();
const rpc = vi.fn();
const publish = vi.fn(async () => ({ messageId: 'm1' }));

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getClaims } }) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock('@/lib/queue', () => ({ publishGenerationJob: (...a: any[]) => publish(...a) }));

import { startGeneration } from '@/app/actions/generate';

const valid = {
  model: 'gpt_image_2', quality: 'medium', stylePresetId: '11111111-1111-1111-1111-111111111111',
  aspectRatio: '1:1', imageCount: 4, sourceObjectPaths: ['u1/a.png'],
};

beforeEach(() => vi.clearAllMocks());

describe('startGeneration', () => {
  it('rejects invalid input', async () => {
    const res = await startGeneration({ model: 'gpt_image_2' });
    expect(res).toEqual({ ok: false, error: 'invalid_input' });
  });

  it('rejects the free low-quality tier on the paid path (preview-only)', async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: 'u1' } } });
    const res = await startGeneration({ ...valid, quality: 'low' });
    expect(res).toEqual({ ok: false, error: 'invalid_input' });
    expect(rpc).not.toHaveBeenCalled(); // no dispatch, no debit
  });

  it('rejects unauthenticated', async () => {
    getClaims.mockResolvedValue({ data: { claims: null } });
    const res = await startGeneration(valid);
    expect(res).toEqual({ ok: false, error: 'unauthenticated' });
  });

  it('dispatches atomically then publishes with the returned jobId', async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: 'u1' } } });
    rpc.mockResolvedValue({ data: 'job-9', error: null });
    const res = await startGeneration(valid);
    expect(res).toEqual({ ok: true, jobId: 'job-9' });
    // medium gpt_image_2 = 1 credit/img * 4 imgs = 4
    expect(rpc).toHaveBeenCalledWith('dispatch_generation_job', expect.objectContaining({
      p_user_id: 'u1', p_credits_cost: 4, p_is_preview: false, p_image_count: 4,
    }));
    expect(publish).toHaveBeenCalledWith('job-9');
  });

  it('maps the guard error to insufficient_credits and does NOT publish', async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: 'u1' } } });
    rpc.mockResolvedValue({ data: null, error: { message: 'insufficient_credits: balance 0 + delta -4 < 0' } });
    const res = await startGeneration(valid);
    expect(res).toEqual({ ok: false, error: 'insufficient_credits' });
    expect(publish).not.toHaveBeenCalled();
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/unit/generate-action.spec.ts`  Expected: FAIL with "Cannot find module '@/app/actions/generate'".
- [ ] **Step 3: Write minimal implementation** — Create `src/app/actions/generate.ts`:
```ts
'use server';

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { publishGenerationJob } from '@/lib/queue';
import { CREDIT_COST } from '@/lib/constants';

const schema = z.object({
  model: z.enum(['gpt_image_2', 'nano_banana_pro', 'nano_banana_flash']),
  // 'low' is the FREE watermarked preview tier and is reachable ONLY via
  // startPreview (which forces is_preview=true so generateBatch watermarks).
  // The paid batch accepts HD tiers only — otherwise a caller could request
  // quality:'low' (credits_cost 0, is_preview=false => NO watermark) and get
  // unwatermarked images for free.
  quality: z.enum(['medium', 'high']),
  stylePresetId: z.string().uuid(),
  aspectRatio: z.enum(['1:1', '4:5']),
  imageCount: z.number().int().min(1).max(40),
  sourceObjectPaths: z.array(z.string()).min(1),
});

type Result = { ok: true; jobId: string } | { ok: false; error: string };

export async function startGeneration(input: unknown): Promise<Result> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'invalid_input' };
  const v = parsed.data;

  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub as string | undefined;
  if (!userId) return { ok: false, error: 'unauthenticated' };

  const perImage = CREDIT_COST[v.model]?.[v.quality] ?? 0;
  const creditsCost = perImage * v.imageCount;
  // Safety net: the paid path must always cost credits (guards against a
  // misconfigured CREDIT_COST resolving an HD tier to 0 => free unwatermarked).
  if (creditsCost <= 0) return { ok: false, error: 'invalid_input' };

  const admin = createAdminClient();
  const { data: jobId, error } = await admin.rpc('dispatch_generation_job', {
    p_user_id: userId,
    p_model: v.model,
    p_quality: v.quality,
    p_style_preset_id: v.stylePresetId,
    p_aspect_ratio: v.aspectRatio,
    p_image_count: v.imageCount,
    p_source_object_paths: v.sourceObjectPaths,
    p_credits_cost: creditsCost,
    p_is_preview: false,
  });

  if (error) {
    if (error.message?.includes('insufficient_credits')) return { ok: false, error: 'insufficient_credits' };
    return { ok: false, error: 'dispatch_failed' };
  }

  await publishGenerationJob(jobId as string);
  return { ok: true, jobId: jobId as string };
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/unit/generate-action.spec.ts`  Expected: PASS (5 tests).
- [ ] **Step 5: Commit** — `git add src/app/actions/generate.ts tests/unit/generate-action.spec.ts && git commit -m "P2: startGeneration action (zod -> atomic dispatch RPC -> queue publish)"`

---

### Task 9: Free preview server action (`actions/preview.ts`)
**Files:**
- Create: `src/app/actions/preview.ts`
- Test: `tests/unit/preview-action.spec.ts`
**Interfaces:**
- Consumes: `createClient` (P0); `createAdminClient` (P0); `publishGenerationJob` (Task 7); `DEFAULTS.PREVIEW_COUNT` (P0 constants).
- Produces: `startPreview(input:unknown):Promise<{ok:true;jobId:string}|{ok:false;error:string}>`.

- [ ] **Step 1: Write the failing test** — Create `tests/unit/preview-action.spec.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const getClaims = vi.fn();
const rpc = vi.fn();
const publish = vi.fn(async () => ({ messageId: 'm1' }));

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getClaims } }) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock('@/lib/queue', () => ({ publishGenerationJob: (...a: any[]) => publish(...a) }));

import { startPreview } from '@/app/actions/preview';

const valid = {
  stylePresetId: '11111111-1111-1111-1111-111111111111',
  aspectRatio: '4:5', sourceObjectPaths: ['u1/a.png'],
};

beforeEach(() => vi.clearAllMocks());

describe('startPreview', () => {
  it('dispatches a free, preview, low-quality job of PREVIEW_COUNT images', async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: 'u1' } } });
    rpc.mockResolvedValue({ data: 'prev-1', error: null });
    const res = await startPreview(valid);
    expect(res).toEqual({ ok: true, jobId: 'prev-1' });
    expect(rpc).toHaveBeenCalledWith('dispatch_generation_job', expect.objectContaining({
      p_user_id: 'u1', p_quality: 'low', p_credits_cost: 0, p_is_preview: true, p_image_count: 3,
    }));
    expect(publish).toHaveBeenCalledWith('prev-1');
  });

  it('rejects unauthenticated (previews still require a logged-in uploader)', async () => {
    getClaims.mockResolvedValue({ data: { claims: null } });
    const res = await startPreview(valid);
    expect(res).toEqual({ ok: false, error: 'unauthenticated' });
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/unit/preview-action.spec.ts`  Expected: FAIL with "Cannot find module '@/app/actions/preview'".
- [ ] **Step 3: Write minimal implementation** — Create `src/app/actions/preview.ts`:
```ts
'use server';

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { publishGenerationJob } from '@/lib/queue';
import { DEFAULTS } from '@/lib/constants';

const schema = z.object({
  model: z.enum(['gpt_image_2', 'nano_banana_pro', 'nano_banana_flash']).default('gpt_image_2'),
  stylePresetId: z.string().uuid(),
  aspectRatio: z.enum(['1:1', '4:5']),
  sourceObjectPaths: z.array(z.string()).min(1),
});

type Result = { ok: true; jobId: string } | { ok: false; error: string };

export async function startPreview(input: unknown): Promise<Result> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'invalid_input' };
  const v = parsed.data;

  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub as string | undefined;
  if (!userId) return { ok: false, error: 'unauthenticated' };

  const admin = createAdminClient();
  const { data: jobId, error } = await admin.rpc('dispatch_generation_job', {
    p_user_id: userId,
    p_model: v.model,
    p_quality: 'low',
    p_style_preset_id: v.stylePresetId,
    p_aspect_ratio: v.aspectRatio,
    p_image_count: DEFAULTS.PREVIEW_COUNT,
    p_source_object_paths: v.sourceObjectPaths,
    p_credits_cost: 0,
    p_is_preview: true,
  });

  if (error) return { ok: false, error: 'dispatch_failed' };

  await publishGenerationJob(jobId as string);
  return { ok: true, jobId: jobId as string };
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/unit/preview-action.spec.ts`  Expected: PASS (2 tests).
- [ ] **Step 5: Commit** — `git add src/app/actions/preview.ts tests/unit/preview-action.spec.ts && git commit -m "P2: startPreview action (free low-quality watermarked preview)"`

---

### Task 10: Fluid push worker route + queue trigger config (`api/queue/generate/route.ts`, `vercel.json`)
**Files:**
- Create: `src/app/api/queue/generate/route.ts`
- Modify: `vercel.json` (add `functions` entry: `maxDuration` 300 + `experimentalTriggers` topic `generate`)
- Test: `tests/unit/queue-route.spec.ts`
**Interfaces:**
- Consumes: `handleCallback` from `@vercel/queue`; `processGenerationJob` (Task 6).
- Produces: `POST` route handler + `maxDuration = 300`; `vercel.json` `queue/v2beta` trigger on topic `generate`.

- [ ] **Step 1: Write the failing test** — Create `tests/unit/queue-route.spec.ts`:
```ts
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const process_ = vi.fn(async () => {});
// handleCallback returns the raw handler so we can invoke it directly in tests.
vi.mock('@vercel/queue', () => ({ handleCallback: (fn: any) => fn }));
vi.mock('@/lib/generation', () => ({ processGenerationJob: (...a: any[]) => process_(...a) }));

import { POST, maxDuration } from '@/app/api/queue/generate/route';

describe('queue worker route', () => {
  it('exports maxDuration 300 (Fluid worker budget)', () => {
    expect(maxDuration).toBe(300);
  });

  it('POST forwards the jobId to processGenerationJob', async () => {
    await (POST as any)({ jobId: 'job-77' }, { messageId: 'm', topic: 'generate' });
    expect(process_).toHaveBeenCalledWith('job-77');
  });

  it('vercel.json wires the generate topic to the worker route with maxDuration 300', () => {
    const cfg = JSON.parse(readFileSync('vercel.json', 'utf8'));
    const fn = cfg.functions['src/app/api/queue/generate/route.ts'];
    expect(fn.maxDuration).toBe(300);
    expect(fn.experimentalTriggers).toContainEqual({ type: 'queue/v2beta', topic: 'generate' });
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/unit/queue-route.spec.ts`  Expected: FAIL with "Cannot find module '@/app/api/queue/generate/route'".
- [ ] **Step 3: Write minimal implementation** — Create `src/app/api/queue/generate/route.ts`:
```ts
import { handleCallback } from '@vercel/queue';
import { processGenerationJob } from '@/lib/generation';

// Fluid worker budget (M0: 75-172s/image; parallel fan-out). 800s on Pro.
export const maxDuration = 300;
export const runtime = 'nodejs';

/** queue/v2beta push consumer for the `generate` topic. Vercel authenticates
 *  the callback; the worker is idempotent via the queued->processing CAS. */
export const POST = handleCallback(async (message: { jobId: string }) => {
  await processGenerationJob(message.jobId);
});
```
Then Modify `vercel.json` — merge this `functions` entry (create the file with this content if P0 has not yet; otherwise add the key alongside P0's `regions`):
```json
{
  "regions": ["icn1"],
  "functions": {
    "src/app/api/queue/generate/route.ts": {
      "maxDuration": 300,
      "experimentalTriggers": [{ "type": "queue/v2beta", "topic": "generate" }]
    }
  }
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/unit/queue-route.spec.ts`  Expected: PASS (3 tests).
- [ ] **Step 5: Commit** — `git add src/app/api/queue/generate/route.ts vercel.json tests/unit/queue-route.spec.ts && git commit -m "P2: Fluid queue worker route + queue/v2beta trigger (maxDuration 300, icn1)"`

---

### Task 11: Realtime job subscription (`realtime.ts`)
**Files:**
- Create: `src/lib/realtime.ts`
- Test: `tests/unit/realtime.spec.ts`
**Interfaces:**
- Consumes: `SupabaseClient` (from `@supabase/supabase-js`); `GenerationJob` type. The private topic string is `job:{uid}` — it MUST match the `'job:'` prefix emitted by the 0001 `broadcast_generation_job` trigger and consumed by the 0003 `split_part(realtime.topic(),':',2)` RLS policy. (No `realtimeJobTopic` helper exists in the canonical §6 constants, so the literal is kept inline here.)
- Produces: `mapJobRecord(r:any):GenerationJob`; `subscribeToJob(supabase:SupabaseClient, userId:string, onJob:(job:GenerationJob)=>void):()=>void`.

- [ ] **Step 1: Write the failing test** — Create `tests/unit/realtime.spec.ts`:
```ts
import { describe, it, expect, vi } from 'vitest';
import { mapJobRecord, subscribeToJob } from '@/lib/realtime';

function fakeSupabase() {
  const handlers: Record<string, (m: any) => void> = {};
  const channel: any = {
    on: vi.fn((_type: string, filter: { event: string }, cb: (m: any) => void) => {
      handlers[filter.event] = cb;
      return channel;
    }),
    subscribe: vi.fn(() => channel),
  };
  const supabase: any = {
    realtime: { setAuth: vi.fn() },
    channel: vi.fn(() => channel),
    removeChannel: vi.fn(),
  };
  return { supabase, channel, handlers };
}

describe('mapJobRecord', () => {
  it('maps a snake_case broadcast record to a camelCase GenerationJob', () => {
    const job = mapJobRecord({
      id: 'j1', user_id: 'u1', status: 'processing', model: 'gpt_image_2', quality: 'low',
      style_preset_id: 'p1', aspect_ratio: '1:1', image_count: 3,
      source_object_paths: ['u1/a.png'], output_object_paths: ['u1/j1/0.png'],
      credits_cost: 0, is_preview: true, error: null,
      created_at: 't', started_at: 't', completed_at: null,
    });
    expect(job.userId).toBe('u1');
    expect(job.isPreview).toBe(true);
    expect(job.outputObjectPaths).toEqual(['u1/j1/0.png']);
  });
});

describe('subscribeToJob', () => {
  it('opens the private job:{uid} channel, sets auth, and maps UPDATE broadcasts', () => {
    const { supabase, handlers } = fakeSupabase();
    const seen: any[] = [];
    const unsub = subscribeToJob(supabase, 'u1', (j) => seen.push(j));

    expect(supabase.realtime.setAuth).toHaveBeenCalled();
    expect(supabase.channel).toHaveBeenCalledWith('job:u1', { config: { private: true } });

    handlers['UPDATE']({ payload: { record: { id: 'j1', user_id: 'u1', status: 'done', output_object_paths: [], image_count: 1 } } });
    expect(seen[0].status).toBe('done');

    unsub();
    expect(supabase.removeChannel).toHaveBeenCalled();
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/unit/realtime.spec.ts`  Expected: FAIL with "Cannot find module '@/lib/realtime'".
- [ ] **Step 3: Write minimal implementation** — Create `src/lib/realtime.ts`:
```ts
'use client';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { GenerationJob } from '@/lib/types';

/** Private Realtime topic for a user's generation jobs. MUST stay in sync with
 *  the 0001 broadcast trigger (`'job:' || user_id`) and the 0003 realtime.messages
 *  RLS policy (`split_part(realtime.topic(), ':', 2) = auth.uid()`). */
const jobTopic = (userId: string) => `job:${userId}`;

export function mapJobRecord(r: any): GenerationJob {
  return {
    id: r.id,
    userId: r.user_id,
    status: r.status,
    model: r.model,
    quality: r.quality,
    stylePresetId: r.style_preset_id ?? null,
    aspectRatio: r.aspect_ratio ?? null,
    imageCount: r.image_count,
    sourceObjectPaths: r.source_object_paths ?? [],
    outputObjectPaths: r.output_object_paths ?? [],
    creditsCost: r.credits_cost,
    isPreview: r.is_preview,
    error: r.error ?? null,
    createdAt: r.created_at,
    startedAt: r.started_at ?? null,
    completedAt: r.completed_at ?? null,
  };
}

/** Subscribe to the owner's private job:{uid} broadcast channel. The 0001
 *  broadcast trigger emits INSERT/UPDATE events (tg_op); realtime.messages RLS
 *  (0003) restricts each user to their own topic. Returns an unsubscribe fn. */
export function subscribeToJob(
  supabase: SupabaseClient,
  userId: string,
  onJob: (job: GenerationJob) => void,
): () => void {
  supabase.realtime.setAuth();
  const channel = supabase
    .channel(jobTopic(userId), { config: { private: true } })
    .on('broadcast', { event: 'INSERT' }, ({ payload }: any) => onJob(mapJobRecord(payload.record)))
    .on('broadcast', { event: 'UPDATE' }, ({ payload }: any) => onJob(mapJobRecord(payload.record)))
    .subscribe();
  return () => {
    supabase.removeChannel(channel);
  };
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/unit/realtime.spec.ts`  Expected: PASS (2 tests).
- [ ] **Step 5: Commit** — `git add src/lib/realtime.ts tests/unit/realtime.spec.ts && git commit -m "P2: Realtime private job channel subscribe + record mapper"`

---

### Task 12: Realtime progress UI (`ProgressPanel.tsx`)
**Files:**
- Create: `src/components/create/ProgressPanel.tsx`
- Test: `tests/unit/progress-panel.spec.tsx`
- Modify: `package.json` (add dev deps `@testing-library/react @testing-library/jest-dom jsdom`)
**Interfaces:**
- Consumes: `createClient` (P0 browser client); `subscribeToJob` (Task 11); `GenerationJob` type.
- Produces: `ProgressPanel({ userId, jobId }: { userId: string; jobId: string })` React component.

- [ ] **Step 1: Write the failing test** — install: `npm i -D @testing-library/react @testing-library/jest-dom jsdom`. Create `tests/unit/progress-panel.spec.tsx`:
```tsx
// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';

let capturedCb: ((j: any) => void) | null = null;
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({}) }));
vi.mock('@/lib/realtime', () => ({
  subscribeToJob: (_s: any, _u: string, cb: (j: any) => void) => {
    capturedCb = cb;
    return () => {};
  },
}));

import { ProgressPanel } from '@/components/create/ProgressPanel';

describe('ProgressPanel', () => {
  it('renders live status + progress as job broadcasts arrive', async () => {
    render(<ProgressPanel userId="u1" jobId="j1" />);
    expect(screen.getByTestId('status').textContent).toBe('queued');

    await act(async () => {
      capturedCb!({ id: 'j1', status: 'processing', imageCount: 3, outputObjectPaths: ['u1/j1/0.png'] });
    });
    expect(screen.getByTestId('status').textContent).toBe('processing');
    expect(screen.getByTestId('progress').textContent).toBe('1 / 3');
    expect(screen.getAllByTestId('output')).toHaveLength(1);
  });

  it('ignores broadcasts for other jobs', async () => {
    render(<ProgressPanel userId="u1" jobId="j1" />);
    await act(async () => {
      capturedCb!({ id: 'OTHER', status: 'done', imageCount: 3, outputObjectPaths: [] });
    });
    expect(screen.getByTestId('status').textContent).toBe('queued');
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/unit/progress-panel.spec.tsx`  Expected: FAIL with "Cannot find module '@/components/create/ProgressPanel'".
- [ ] **Step 3: Write minimal implementation** — Create `src/components/create/ProgressPanel.tsx`:
```tsx
'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { subscribeToJob } from '@/lib/realtime';
import type { GenerationJob } from '@/lib/types';

export function ProgressPanel({ userId, jobId }: { userId: string; jobId: string }) {
  const [job, setJob] = useState<GenerationJob | null>(null);

  useEffect(() => {
    const supabase = createClient();
    const unsub = subscribeToJob(supabase, userId, (j) => {
      if (j.id === jobId) setJob(j);
    });
    return unsub;
  }, [userId, jobId]);

  const total = job?.imageCount ?? 0;
  const done = job?.outputObjectPaths.length ?? 0;
  const status = job?.status ?? 'queued';

  return (
    <div data-testid="progress-panel">
      <p data-testid="status">{status}</p>
      <p data-testid="progress">
        {done} / {total}
      </p>
      {status === 'failed' && <p data-testid="error">{job?.error}</p>}
      <ul>
        {(job?.outputObjectPaths ?? []).map((p) => (
          <li key={p} data-testid="output">
            {p}
          </li>
        ))}
      </ul>
    </div>
  );
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/unit/progress-panel.spec.tsx`  Expected: PASS (2 tests).
- [ ] **Step 5: Commit** — `git add src/components/create/ProgressPanel.tsx tests/unit/progress-panel.spec.tsx package.json package-lock.json && git commit -m "P2: Realtime ProgressPanel (live status + streamed outputs)"`

---

## Final verification (run the whole P2 suite)

- [ ] **All unit tests green:** `npx vitest run` (excludes the integration test only if Docker is down — otherwise it runs too). Expected: PASS across `credits`, `openai`, `gateway`, `preview`, `generation`, `queue`, `generate-action`, `preview-action`, `queue-route`, `realtime`, `progress-panel`.
- [ ] **Money-integrity integration proof:** `npx supabase start && npx supabase db reset --local && npx vitest run tests/integration/generation-pipeline.spec.ts` — proves atomic dispatch, balance-guard rollback (no orphan job), free-preview no-debit, array-append, and the realtime private-channel policy.
- [ ] **Typecheck:** `npx tsc --noEmit`. Expected: no errors.
- [ ] **Deliverable walkthrough (manual, on a deployed preview or local `npm run dev` + `supabase start`):**
  1. Logged-in user with credits calls `startGeneration` → one transaction debits the ledger (balance guard ≥ 0) and inserts a `queued` job; `publishGenerationJob` fires with `idempotencyKey = jobId`.
  2. `queue/v2beta` push worker at `/api/queue/generate` claims the job (`queued → processing`), parallel-fans-out `gpt-image-2` `images.edit` (NO `input_fidelity`), streams each finished image to `generated/{uid}/` and appends its path (live Realtime progress on `job:{uid}` via `ProgressPanel`), then flips `done`.
  3. Force a failure (e.g. bad source path) → job flips `failed` and `refundCredits` restores the balance.
  4. Pre-payment: `startPreview` produces `PREVIEW_COUNT` free, watermarked, `quality:'low'` images with zero ledger movement.

## Coverage of P2 spec requirements

- Spec §6/§10 async dispatch (atomic ledger debit + job insert, then queue publish, idempotency = job_id) → Tasks 2, 8.
- Spec §8/§16 OpenAI `gpt-image-2` `images.edit`, NO `input_fidelity`, quality low/medium/high, parallel fan-out + streaming → Tasks 3, 6.
- Spec §5 free watermarked low-quality preview pre-payment → Tasks 5, 9.
- Spec §6/§10 Fluid worker `maxDuration` 300 + APAC (icn1) + failed→auto-refund → Tasks 6, 10.
- Spec §6/§10 Realtime private-channel progress → Tasks 2 (RLS), 11, 12.
- Global money-integrity (server-only secret-key writes, guard ≥ 0, RLS SELECT-own) → Tasks 1, 2.
- **Deferred (explicit):** Nano Banana generation (Google billing) — resolver only (Task 4); AI-SDK-v7 Gateway call path; TanStack Query polling fallback (P4). P4 seed migration must renumber to `0004`.
