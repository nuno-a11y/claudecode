# Architecture Contract — AI Profile Generator

- **Date:** 2026-07-03
- **Status:** Canonical. This document is the **single source of truth** every milestone plan (P0–P4) references verbatim for schema, types, names, env vars, and constraints. Plans MUST NOT redefine any of these — they link here.
- **Inputs:** `docs/superpowers/specs/2026-07-03-ai-profile-generator-design.md` (design spec), `docs/superpowers/spikes/2026-07-03-m0-findings.md` (M0 GO gate).
- **Stack (verified in repo):** Next.js 16.2.10 · React 19.2.4 · Tailwind v4 · @supabase/ssr 0.12 · @supabase/supabase-js 2.110 · zod 4. Supabase `init`ed + linked. Git init, no commits.

---

## 1. Milestones

Each milestone produces working, independently testable software. M0 (feasibility) already passed.

| id | slug | goal | deliverable (independently testable) | dependsOn |
|---|---|---|---|---|
| **P0** | foundation-auth | Finalize Next.js config, stand up the 3 `@supabase/ssr` clients + middleware, ship the full DB schema/RLS migration, wire Kakao/Google auth, and ko/en i18n base. | A deployed app where a user logs in via Kakao or Google, a `profiles` row is auto-created, middleware refreshes the session, ko is the default locale, and the schema+RLS migration applies cleanly (SELECT-own verified, client writes to ledger/jobs/orders rejected). | — (M0) |
| **P1** | upload-storage | Signed selfie upload to private buckets with in-flow quality check and Storage RLS. | Logged-in user uploads 10–15 selfies via server-action-issued signed URLs into `user-uploads/{uid}/`; bad-quality images (non-frontal/low-light/multi-face) are rejected in flow; another user cannot read the objects (Storage RLS). | P0 |
| **P2** | generation-pipeline | OpenAI `gpt-image-2` (`images.edit`) generation via credits ledger atomic debit + `generation_jobs` + Vercel Queue + Fluid worker + Realtime status + free low-quality preview. | User with credits triggers a batch: one transaction debits the ledger and inserts a `queued` job; a Fluid worker generates in parallel fan-out (quality `low` preview / `medium` HD), streams completed images to `generated/{uid}/`, flips status `done` (or `failed` + auto-refund) with live Realtime progress. Free watermarked preview works pre-payment. | P0, P1 |
| **P3** | payments-payapp | PayApp adapter behind a `PaymentProvider` interface: `payrequest → payurl` checkout, feedback webhook verify + idempotent grant on `mul_no`, refund. | User buys a credit pack: server creates a `pending` order + PayApp `payurl`; the feedback webhook verifies `linkkey/linkval` + `pay_state` + `price`, grants credits idempotently (retry-safe on `provider_payment_id`), responds body `SUCCESS`; refund posts a compensating `refund` ledger row. | P0, P2 |
| **P4** | productization | Style presets, gallery/download, consent + age gate, pricing UI, i18n polish. | User picks a seeded style preset, completes consent + age gate before upload, generates, browses the gallery, downloads watermark-free HD via signed URL, and sees localized pricing UI (ko/en). | P0, P1, P2, P3 |

---

## 2. Global Constraints

Every task implicitly includes these. Violating any is a defect.

- **Framework floors:** Next.js **16.2.x** (App Router, Turbopack, Node runtime for server code). React 19.2.x. Tailwind v4. zod v4. TypeScript 5.
- **AI SDK:** if the Vercel AI SDK is used it MUST be **v7** (`ai@7` + `@ai-sdk/gateway`); fallbacks `@ai-sdk/openai`, `@google/genai`. Primary generation path uses the **OpenAI SDK `images.edit`** directly (Gateway may not expose edit params).
- **Supabase auth model:** asymmetric JWT + new key format `sb_publishable_*` (client) / `sb_secret_*` (server). **Secret keys are server-only — never `NEXT_PUBLIC_`.** Use `getClaims()`/`getUser()`, never trust `getSession()` for authz.
- **@supabase/ssr cookies:** always use the `getAll`/`setAll` cookie interface (never the deprecated `get`/`set`/`remove`). Three clients: browser, server (RSC/actions/route handlers), middleware (session refresh).
- **Money integrity:** ALL credit/job/order writes happen **server-side with the secret key**. RLS grants **SELECT own only**; clients have **no INSERT/UPDATE/DELETE** on `credits_ledger`, `generation_jobs`, `orders`, `profiles`. Balance truth = `credits_ledger` (append-only); `profiles.credit_balance` is a trigger-maintained cache.
- **No inline generation.** Generation is always queue + async worker. `after()`/`waitUntil` are forbidden (no retry). Dispatch = atomic (ledger debit + job insert) in one transaction, then queue publish with idempotency key = `job_id`.
- **`gpt-image-2` has NO `input_fidelity` param** (M0: returns 400). Do not send it. Identity preserved by reference image alone.
- **Latency reality:** `gpt-image-2` edit is ~75–172s/image at default quality. Batches MUST parallel fan-out, previews MUST use `quality: 'low'`, and completed images stream as they finish. Worker `maxDuration` 300s (800s on Pro).
- **PayApp webhook:** must respond **HTTP 200 with body `SUCCESS`** (no 302 redirect, or delivery fails). Grant is idempotent on `mul_no` (`orders.provider_payment_id` / `credits_ledger.provider_payment_id` UNIQUE). Payment secrets (`PAYAPP_LINKKEY/LINKVAL/USERID`) are server env only. **Never grant credits from `returnurl`** — only from the authenticated feedback webhook.
- **i18n:** `ko` is the default locale, `en` available, i18n-ready structure (next-intl). Korea-first copy.
- **Privacy (PIPA):** uploaded faces = sensitive biometric data — explicit consent, age gate, retention limit, cross-border transfer (OpenAI/Google US) consent. AI-generated disclosure on all outputs; Gemini SynthID is non-removable.
- **Regions:** pin Supabase + Vercel to APAC.

---

## 3. Canonical Database Schema (Supabase Postgres)

Authoritative DDL. Migration `supabase/migrations/0001_init_schema.sql`. Storage buckets/policies land in `0002` (see §7 fileMap).

```sql
-- =====================================================================
-- 0001_init_schema.sql  — profiles, credits_ledger, generation_jobs,
-- orders, style_presets + RLS + balance/broadcast triggers.
-- All money/job/order writes are server-side (secret key) only.
-- =====================================================================

-- ---------- profiles ----------
create table public.profiles (
  id             uuid primary key references auth.users (id) on delete cascade,
  display_name   text,
  avatar_url     text,
  locale         text not null default 'ko',
  credit_balance int  not null default 0,   -- CACHE, maintained by trigger from credits_ledger
  created_at     timestamptz not null default now()
);

-- Auto-create a profile row when an auth user is created.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name, avatar_url, locale)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'name', new.raw_user_meta_data ->> 'full_name'),
    new.raw_user_meta_data ->> 'avatar_url',
    coalesce(new.raw_user_meta_data ->> 'locale', 'ko')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Tables are declared in dependency order so inline FKs resolve:
--   style_presets → orders → generation_jobs → credits_ledger.

-- ---------- style_presets ----------
create table public.style_presets (
  id              uuid primary key default gen_random_uuid(),
  slug            text unique not null,
  name_ko         text not null,
  name_en         text,
  intent          text,                             -- 'trendy' | 'corporate' | 'seasonal' ...
  prompt_template text not null,
  preview_url     text,
  default_model   text not null default 'gpt_image_2'
                    check (default_model in ('gpt_image_2','nano_banana_pro','nano_banana_flash')),
  credits_cost    int  not null default 1,
  is_active       boolean not null default true,
  sort_order      int not null default 0
);

-- ---------- orders ----------
create table public.orders (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references auth.users (id) on delete cascade,
  provider            text not null check (provider in ('payapp','portone')),
  provider_payment_id text not null,               -- PayApp mul_no
  amount_minor        int  not null,               -- KRW is integer-valued; store won amount
  currency            text not null default 'KRW',
  credits_granted     int  not null,
  status              text not null default 'pending'
                        check (status in ('pending','paid','failed','refunded')),
  raw_payload         jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint orders_provider_payment_key unique (provider, provider_payment_id)
);

create index orders_user_id_idx on public.orders (user_id);

-- ---------- generation_jobs ----------
create table public.generation_jobs (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references auth.users (id) on delete cascade,
  status              text not null default 'queued'
                        check (status in ('queued','processing','done','failed')),
  model               text not null
                        check (model in ('gpt_image_2','nano_banana_pro','nano_banana_flash')),
  quality             text not null default 'medium'
                        check (quality in ('low','medium','high')),
  style_preset_id     uuid references public.style_presets (id),
  aspect_ratio        text check (aspect_ratio in ('1:1','4:5')),
  image_count         int  not null default 1,
  source_object_paths text[] not null default '{}',
  output_object_paths text[] not null default '{}',
  credits_cost        int  not null,
  is_preview          boolean not null default false,
  error               text,
  created_at          timestamptz not null default now(),
  started_at          timestamptz,
  completed_at        timestamptz
);

create index generation_jobs_user_id_idx on public.generation_jobs (user_id);
create index generation_jobs_status_idx  on public.generation_jobs (status);

-- Realtime: broadcast job changes to the owner's private channel.
create or replace function public.broadcast_generation_job()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  perform realtime.broadcast_changes(
    'job:' || coalesce(new.user_id, old.user_id)::text, -- topic (private channel)
    tg_op,                                              -- event
    tg_op,                                              -- operation
    tg_table_name,                                      -- table
    tg_table_schema,                                    -- schema
    new,                                                -- new record
    old                                                 -- old record
  );
  return null;
end;
$$;

create trigger trg_generation_jobs_broadcast
  after insert or update on public.generation_jobs
  for each row execute function public.broadcast_generation_job();

-- ---------- credits_ledger (append-only, source of truth) ----------
create table public.credits_ledger (
  id                  bigint generated always as identity primary key,
  user_id             uuid not null references auth.users (id) on delete cascade,
  delta               int  not null,   -- +purchase/+bonus, -debit, +refund
  reason              text not null check (reason in
                        ('purchase','generation_debit','refund','signup_bonus','admin_adjust')),
  job_id              uuid null references public.generation_jobs (id),
  order_id            uuid null references public.orders (id),
  provider_payment_id text null,        -- payment idempotency key (PayApp mul_no)
  created_at          timestamptz not null default now(),
  constraint credits_ledger_provider_payment_id_key unique (provider_payment_id)
);

create index credits_ledger_user_id_idx on public.credits_ledger (user_id);

-- BEFORE INSERT balance guard: reject any row that would drive balance < 0.
create or replace function public.enforce_credit_balance()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
declare
  current_balance int;
begin
  -- Serialize per-user within this transaction: without this, two concurrent
  -- debit inserts for the same user can both read a stale balance under
  -- READ COMMITTED, both pass the check, and both commit (double-spend).
  -- Free when uncontended; blocks concurrent same-user debits until the
  -- first commits/rolls back.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));

  select coalesce(sum(delta), 0) into current_balance
  from public.credits_ledger
  where user_id = new.user_id;

  if current_balance + new.delta < 0 then
    raise exception 'insufficient_credits: balance % + delta % < 0',
      current_balance, new.delta
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger trg_credits_ledger_guard
  before insert on public.credits_ledger
  for each row execute function public.enforce_credit_balance();

-- AFTER INSERT: maintain profiles.credit_balance cache.
create or replace function public.sync_credit_balance()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  update public.profiles
  set credit_balance = credit_balance + new.delta
  where id = new.user_id;
  return new;
end;
$$;

create trigger trg_credits_ledger_sync
  after insert on public.credits_ledger
  for each row execute function public.sync_credit_balance();

-- =====================================================================
-- Row Level Security
-- =====================================================================
alter table public.profiles        enable row level security;
alter table public.credits_ledger  enable row level security;
alter table public.generation_jobs enable row level security;
alter table public.orders          enable row level security;
alter table public.style_presets   enable row level security;

-- profiles: owner may SELECT + UPDATE own display fields; no INSERT/DELETE from client.
create policy "profiles_select_own" on public.profiles
  for select using ((select auth.uid()) = id);
create policy "profiles_update_own" on public.profiles
  for update using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

-- profiles: clients may update only these safe columns; credit_balance/id/created_at
-- stay server/trigger-controlled (RLS is row-level, not column-level).
revoke update on public.profiles from anon, authenticated;
grant  update (display_name, avatar_url, locale) on public.profiles to authenticated;

-- credits_ledger: SELECT own only. No client writes (server secret key bypasses RLS).
create policy "ledger_select_own" on public.credits_ledger
  for select using ((select auth.uid()) = user_id);

-- generation_jobs: SELECT own only. No client writes.
create policy "jobs_select_own" on public.generation_jobs
  for select using ((select auth.uid()) = user_id);

-- orders: SELECT own only. No client writes.
create policy "orders_select_own" on public.orders
  for select using ((select auth.uid()) = user_id);

-- style_presets: active presets are publicly readable.
create policy "presets_select_active" on public.style_presets
  for select using (is_active = true);

-- NOTE: No INSERT/UPDATE/DELETE policies on ledger/jobs/orders/presets ⇒ RLS denies
-- all client writes. The server uses the sb_secret_ key which bypasses RLS entirely.
```

> **Realtime auth:** the `job:{user_id}` topic is a **private** channel; clients must set Realtime auth and RLS on `realtime.messages` (Supabase authorization) so a user can only subscribe to their own topic. Configured in P2.

---

## 4. Shared TypeScript Types

Canonical. Lives in `src/lib/types.ts` (constants in `src/lib/constants.ts`, §6). Plans import, never redefine.

```ts
// ----- Enums / unions (mirror DB CHECK constraints and §6 constants) -----
export type JobStatus     = 'queued' | 'processing' | 'done' | 'failed';
export type LedgerReason  = 'purchase' | 'generation_debit' | 'refund' | 'signup_bonus' | 'admin_adjust';
export type ModelId       = 'gpt_image_2' | 'nano_banana_pro' | 'nano_banana_flash';
export type Quality       = 'low' | 'medium' | 'high';
export type AspectRatio   = '1:1' | '4:5';
export type OrderStatus   = 'pending' | 'paid' | 'failed' | 'refunded';
export type PaymentProviderId = 'payapp' | 'portone';

// ----- Row shapes -----
export interface Profile {
  id: string;
  displayName: string | null;
  avatarUrl: string | null;
  locale: string;
  creditBalance: number;
  createdAt: string;
}

export interface StylePreset {
  id: string;
  slug: string;
  nameKo: string;
  nameEn: string | null;
  intent: string | null;
  promptTemplate: string;
  previewUrl: string | null;
  defaultModel: ModelId;
  creditsCost: number;
  isActive: boolean;
  sortOrder: number;
}

export interface GenerationJob {
  id: string;
  userId: string;
  status: JobStatus;
  model: ModelId;
  quality: Quality;
  stylePresetId: string | null;
  aspectRatio: AspectRatio | null;
  imageCount: number;
  sourceObjectPaths: string[];
  outputObjectPaths: string[];
  creditsCost: number;
  isPreview: boolean;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface Order {
  id: string;
  userId: string;
  provider: PaymentProviderId;
  providerPaymentId: string;   // PayApp mul_no
  amountMinor: number;         // KRW won
  currency: string;
  creditsGranted: number;
  status: OrderStatus;
  rawPayload: unknown;
  createdAt: string;
}

// ----- Payment provider abstraction (adapter; PayApp first) -----
export interface CheckoutRequest {
  userId: string;
  orderId: string;             // our order id, passed as PayApp var1
  goodName: string;
  amountMinor: number;         // KRW, >= 1000
  creditsGranted: number;
}
export interface CheckoutResult {
  payUrl: string;              // redirect target
  providerPaymentId: string;   // PayApp mul_no
}
export interface FeedbackResult {
  ok: boolean;                 // signature + pay_state + price all valid
  orderId: string;             // from var1
  providerPaymentId: string;   // mul_no
  amountMinor: number;
  status: OrderStatus;         // 'paid' | 'failed'
}
export interface RefundResult {
  ok: boolean;
  refundedMinor: number;
}
export interface PaymentProvider {
  readonly id: PaymentProviderId;
  createCheckout(req: CheckoutRequest): Promise<CheckoutResult>;
  /** Parse + verify a raw feedback webhook body (form-encoded) server-side. */
  verifyFeedback(rawForm: Record<string, string>): Promise<FeedbackResult>;
  refund(providerPaymentId: string, amountMinor: number): Promise<RefundResult>;
}

// ----- Credit service (server-only, secret key) -----
/** Atomic: inserts a generation_debit ledger row (balance guard enforces >= 0).
 *  Throws 'insufficient_credits' if guard rejects. Returns the ledger id. */
export function debitCredits(input: {
  userId: string;
  amount: number;              // positive number of credits to debit
  jobId: string;
  reason?: Extract<LedgerReason, 'generation_debit'>;
}): Promise<{ ledgerId: number }>;

/** Compensating positive ledger row for a failed/cancelled job or refund. */
export function refundCredits(input: {
  userId: string;
  amount: number;
  jobId?: string;
  orderId?: string;
  reason: Extract<LedgerReason, 'refund'>;
}): Promise<{ ledgerId: number }>;

/** Idempotent purchase grant from a verified payment (unique on providerPaymentId). */
export function grantPurchase(input: {
  userId: string;
  amount: number;
  orderId: string;
  providerPaymentId: string;
}): Promise<{ granted: boolean }>;  // false if already granted (idempotent no-op)

// ----- Generation service (server-only; called by the queue worker) -----
export interface GenerateBatchInput {
  jobId: string;
  userId: string;
  model: ModelId;
  quality: Quality;
  aspectRatio: AspectRatio;
  imageCount: number;
  sourceObjectPaths: string[]; // selfies in user-uploads/{uid}/
  promptTemplate: string;
  isPreview: boolean;
}
export interface GenerateBatchResult {
  outputObjectPaths: string[]; // in generated/{uid}/
  status: Extract<JobStatus, 'done' | 'failed'>;
  error?: string;
}
/** Parallel fan-out over image_count using OpenAI images.edit (gpt_image_2, NO input_fidelity).
 *  Streams each finished image to Storage and appends to output paths as it completes. */
export function generateBatch(input: GenerateBatchInput): Promise<GenerateBatchResult>;
```

---

## 5. Environment Variables

| name | scope | purpose |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | public | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | public | `sb_publishable_*` key (browser/RSC anon) |
| `SUPABASE_SECRET_KEY` | **server only** | `sb_secret_*` key — bypasses RLS for all money/job/order writes |
| `OPENAI_API_KEY` | server only | primary generation via `images.edit` (gpt-image-2) |
| `AI_GATEWAY_API_KEY` | server only (optional) | Vercel AI Gateway unified key/billing (if SDK v7 path used) |
| `GEMINI_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` | server only (deferred) | Nano Banana preview/premium — deferred until Google billing on |
| `PAYAPP_USERID` | server only | PayApp merchant user id |
| `PAYAPP_LINKKEY` | server only | PayApp API link key |
| `PAYAPP_LINKVAL` | server only | PayApp API link value (feedback verification) |
| `NEXT_PUBLIC_APP_URL` | public | canonical base URL (returnurl/feedbackurl construction) |
| `QUEUE_CONSUMER_SECRET` | server only | shared secret guarding the Fluid worker route (verify queue caller) |

---

## 6. Naming Constants

Canonical values. Lives in `src/lib/constants.ts`. Any string that touches the DB or an external system is defined here once.

```ts
// Job statuses
export const JOB_STATUS = {
  QUEUED: 'queued', PROCESSING: 'processing', DONE: 'done', FAILED: 'failed',
} as const;

// Ledger reasons
export const LEDGER_REASON = {
  PURCHASE: 'purchase', GENERATION_DEBIT: 'generation_debit', REFUND: 'refund',
  SIGNUP_BONUS: 'signup_bonus', ADMIN_ADJUST: 'admin_adjust',
} as const;

// Model ids (DB value ↔ AI Gateway id)
export const MODEL_ID = {
  GPT_IMAGE_2: 'gpt_image_2',
  NANO_BANANA_PRO: 'nano_banana_pro',
  NANO_BANANA_FLASH: 'nano_banana_flash',
} as const;
export const GATEWAY_MODEL = {
  gpt_image_2: 'openai/gpt-image-2',
  nano_banana_pro: 'google/gemini-3-pro-image',
  nano_banana_flash: 'google/gemini-3.1-flash-image',
} as const;

// Storage buckets (both PRIVATE)
export const BUCKET = { USER_UPLOADS: 'user-uploads', GENERATED: 'generated' } as const;

// Route paths
export const ROUTE = {
  PAYAPP_WEBHOOK: '/api/payapp/webhook',   // PayApp feedback (respond body 'SUCCESS')
  QUEUE_WORKER:   '/api/queue/generate',   // Fluid push consumer
  AUTH_CALLBACK:  '/auth/callback',        // OAuth code exchange
  AUTH_SIGNOUT:   '/auth/signout',
} as const;

// Payment
export const PAYAPP = {
  API_URL: 'https://api.payapp.kr/oapi/apiLoad.html',
  CMD_PAYREQUEST: 'payrequest',
  CMD_PAYCANCEL: 'paycancel',
  FEEDBACK_OK_BODY: 'SUCCESS',   // MUST be response body on 200
  MIN_PRICE_KRW: 1000,
} as const;

// Default credit cost per (model, quality). Preview is free (0).
export const CREDIT_COST: Record<string, Record<string, number>> = {
  gpt_image_2:       { low: 0, medium: 1, high: 3 },   // low = free preview
  nano_banana_pro:   { low: 0, medium: 2, high: 4 },
  nano_banana_flash: { low: 0, medium: 1, high: 2 },
};

export const DEFAULTS = {
  LOCALE: 'ko',
  LOCALES: ['ko', 'en'] as const,
  ASPECT_RATIOS: ['1:1', '4:5'] as const,
  HD_BATCH_COUNT: 12,       // scaled down from 20-40 per M0 latency finding
  PREVIEW_COUNT: 3,         // free watermarked preview images
  SIGNUP_BONUS_CREDITS: 0,
} as const;
```

---

## 7. File Map

Files to be created across milestones. Small, single-responsibility. Paths are repo-relative.

| path | responsibility | milestone |
|---|---|---|
| `next.config.ts` | Finalize Next config (image domains, APAC, experimental flags) | P0 |
| `vercel.json` | Fluid Compute / function `maxDuration` (300s) + region pin | P0 |
| `src/lib/env.ts` | zod-validated, typed env accessor (throws on missing/misplaced) | P0 |
| `src/lib/types.ts` | Canonical shared TS types (§4) | P0 |
| `src/lib/constants.ts` | Canonical naming constants (§6) | P0 |
| `src/lib/supabase/client.ts` | Browser Supabase client (`createBrowserClient`) | P0 |
| `src/lib/supabase/server.ts` | Server client (RSC/actions/routes, `getAll`/`setAll` cookies) | P0 |
| `src/lib/supabase/middleware.ts` | `updateSession` helper (refresh + `getClaims`) | P0 |
| `src/lib/supabase/admin.ts` | Server-only admin client with `sb_secret_` key (RLS bypass) | P0 |
| `src/middleware.ts` | Next middleware: session refresh + i18n locale routing | P0 |
| `src/i18n/routing.ts` | next-intl locales (`ko` default, `en`) + routing config | P0 |
| `src/i18n/request.ts` | next-intl per-request config | P0 |
| `messages/ko.json` | Korean strings (default) | P0 |
| `messages/en.json` | English strings | P0 |
| `supabase/migrations/0001_init_schema.sql` | Full schema + RLS + triggers (§3) | P0 |
| `src/app/[locale]/layout.tsx` | Locale-aware root layout (NextIntlClientProvider) | P0 |
| `src/app/[locale]/page.tsx` | Landing: style gallery + before/after | P0 |
| `src/app/[locale]/login/page.tsx` | Login page (Kakao primary, Google) | P0 |
| `src/lib/auth/actions.ts` | Server actions: `signInWithKakao`, `signInWithGoogle`, `signOut` | P0 |
| `src/app/auth/callback/route.ts` | OAuth code → session exchange | P0 |
| `src/app/auth/signout/route.ts` | Sign-out route handler | P0 |
| `supabase/migrations/0002_storage_buckets.sql` | Private `user-uploads` + `generated` buckets + Storage RLS | P1 |
| `src/lib/storage.ts` | Signed upload/download URL helpers (server) | P1 |
| `src/app/actions/upload.ts` | Server action: issue signed upload URL into `user-uploads/{uid}/` | P1 |
| `src/lib/quality-check.ts` | In-flow selfie quality check (frontal/lighting/single-face) | P1 |
| `src/app/[locale]/create/upload/page.tsx` | Upload step UI | P1 |
| `src/components/upload/Dropzone.tsx` | Client dropzone + progress | P1 |
| `src/lib/ai/openai.ts` | OpenAI `images.edit` wrapper (NO input_fidelity) | P2 |
| `src/lib/ai/gateway.ts` | AI Gateway model resolver (`GATEWAY_MODEL`) fallback path | P2 |
| `src/lib/generation.ts` | `generateBatch` service: parallel fan-out + stream to Storage | P2 |
| `src/lib/credits.ts` | `debitCredits`/`refundCredits`/`grantPurchase` (server, atomic) | P2 |
| `src/lib/queue.ts` | Vercel Queue publish helper (idempotency = job_id) | P2 |
| `src/lib/realtime.ts` | Client subscribe to `job:{uid}` private channel | P2 |
| `src/app/actions/generate.ts` | Server action: validate → atomic debit + job insert → publish | P2 |
| `src/app/actions/preview.ts` | Server action: free watermarked low-quality preview | P2 |
| `src/lib/preview.ts` | Preview generation + watermark overlay | P2 |
| `src/app/api/queue/generate/route.ts` | Fluid push worker: processing → generate → done/failed+refund | P2 |
| `src/components/create/ProgressPanel.tsx` | Realtime progress + streamed results | P2 |
| `src/lib/payments/types.ts` | `PaymentProvider` interface re-export + payment DTOs | P3 |
| `src/lib/payments/payapp.ts` | PayApp adapter: `createCheckout`/`verifyFeedback`/`refund` | P3 |
| `src/lib/payments/index.ts` | Provider factory (`getPaymentProvider`) | P3 |
| `src/lib/orders.ts` | Order create/update service (server, secret key) | P3 |
| `src/app/actions/checkout.ts` | Server action: create pending order + PayApp payurl | P3 |
| `src/app/api/payapp/webhook/route.ts` | Feedback webhook: verify + idempotent grant + body `SUCCESS` | P3 |
| `src/app/[locale]/billing/page.tsx` | Credit pack purchase UI | P3 |
| `supabase/migrations/0003_seed_style_presets.sql` | Seed 8–12 launch style presets | P4 |
| `src/app/[locale]/create/style/page.tsx` | Style preset + aspect ratio picker | P4 |
| `src/components/style/PresetGrid.tsx` | Preset grid (from `style_presets`) | P4 |
| `src/app/[locale]/gallery/page.tsx` | Results gallery + HD download | P4 |
| `src/lib/download.ts` | Signed download URL for `generated/{uid}/` | P4 |
| `src/app/actions/download.ts` | Server action: issue signed download URL (own objects) | P4 |
| `src/components/consent/ConsentAgeGate.tsx` | Consent + age gate before upload | P4 |
| `src/app/[locale]/pricing/page.tsx` | Localized pricing / credit packs | P4 |

---

## 8. Cross-cutting invariants (quick reference)

- Storage layout: selfies → `user-uploads/{uid}/…`, outputs → `generated/{uid}/…`; both buckets **private**, Storage RLS scopes by `{uid}` = `auth.uid()`.
- Dispatch transaction (P2): `debitCredits` (ledger insert, guard enforces ≥0) + `generation_jobs` insert as one unit; only then `queue.publish(jobId)`.
- Worker (P2): mark `processing` (+`started_at`) → `generateBatch` → on success `done` (+`output_object_paths`, `completed_at`); on failure `failed` (+`error`) and `refundCredits`.
- Webhook (P3): verify `userid`+`linkkey`+`linkval`, confirm `pay_state` complete and `price` matches order, look up by `var1`/`mul_no`, then `orders`→`paid` + `grantPurchase` (idempotent on `mul_no`), respond `200 SUCCESS`.
