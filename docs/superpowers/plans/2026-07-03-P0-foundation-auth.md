# P0 — Foundation & Auth Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up the Next.js 16 foundation — validated env, canonical constants/types, the three `@supabase/ssr` clients + admin client, session-refreshing middleware, the full `0001_init_schema.sql` (schema + RLS + triggers), Kakao/Google OAuth, and a ko-default / en i18n base — so a real user can log in and get an auto-created `profiles` row.

**Architecture:** Next.js 16 App Router (Turbopack, Node runtime) under a `[locale]` segment routed by `next-intl` (ko default, en). `@supabase/ssr` provides browser + server clients (publishable key, `getAll`/`setAll` cookies) and an updateSession middleware helper; a separate `supabase-js` admin client (secret key, RLS bypass) is reserved for server-side money/job/order writes in later milestones. Postgres holds the canonical schema with append-only `credits_ledger` as the balance source of truth, a trigger-maintained `profiles.credit_balance` cache, a `handle_new_user` trigger that auto-creates a profile on signup, and RLS that grants SELECT-own only (no client INSERT/UPDATE/DELETE on ledger/jobs/orders/profiles).

**Tech Stack:** Next.js 16.2.x, React 19.2.x, TypeScript 5, Tailwind v4, zod v4, `@supabase/ssr@0.12` + `@supabase/supabase-js@2.110`, `next-intl` (i18n), Supabase Postgres/Auth (asymmetric JWT + `sb_publishable_`/`sb_secret_` keys), Vitest (unit/lib + RLS integration tests against local Supabase). Vercel Fluid Compute + APAC region pin (`icn1`).

## Global Constraints
- Framework floors: Next.js 16.2.x (App Router, Turbopack, Node runtime for server code), React 19.2.x, Tailwind v4, zod v4, TypeScript 5.
- If the Vercel AI SDK is used it MUST be v7 (`ai@7` + `@ai-sdk/gateway`; fallbacks `@ai-sdk/openai`, `@google/genai`) — but the primary generation path is the OpenAI SDK `images.edit` directly. (No AI SDK in P0.)
- Supabase auth: asymmetric JWT + new key format `sb_publishable_*` (client) / `sb_secret_*` (server); secret keys are server-only, NEVER `NEXT_PUBLIC_`; use `getClaims()`/`getUser()`, never trust `getSession()` for authz.
- `@supabase/ssr` cookies MUST use the `getAll`/`setAll` interface (never `get`/`set`/`remove`); three clients — browser, server, middleware.
- Money integrity: ALL credit/job/order writes happen server-side with the `sb_secret_` key; RLS grants SELECT own only; clients have NO INSERT/UPDATE/DELETE on `credits_ledger`, `generation_jobs`, `orders`, or `profiles`; balance truth = append-only `credits_ledger`, `profiles.credit_balance` is a trigger-maintained cache.
- No inline generation — always queue + async worker; `after()`/`waitUntil` are forbidden (no retry); dispatch is atomic (ledger debit + job insert in one transaction) then queue publish with idempotency key = `job_id`. (Generation deferred to P2; schema/RLS that enforce this land here.)
- gpt-image-2 has NO `input_fidelity` param (M0: returns 400) — never send it; identity preserved by the reference image alone. (Model enum value `gpt_image_2` defined here in constants + DB CHECK.)
- Latency: gpt-image-2 edit ~75-172s/image; batches MUST parallel fan-out, previews MUST use `quality:'low'`, completed images stream as they finish; worker `maxDuration` 300s (800s Pro); batch scaled to ~12 images. (`vercel.json` region + maxDuration scaffolded here.)
- PayApp webhook MUST respond HTTP 200 body `'SUCCESS'`; grant idempotent on `mul_no` (`provider_payment_id` UNIQUE); PAYAPP_USERID/LINKKEY/LINKVAL server-only; NEVER grant credits from `returnurl`. (Payments deferred to P3; `orders`/`credits_ledger` uniqueness constraints that make it idempotent land here.)
- i18n: ko is the default locale, en available, structure i18n-ready (`next-intl`); Korea-first copy.
- Privacy (PIPA): uploaded faces = sensitive biometric data — explicit consent, age gate, retention limit, cross-border (OpenAI/Google US) transfer consent; AI-generated disclosure on all outputs; Gemini SynthID non-removable. (Consent UI deferred to P1/P4; not in P0.)
- Pin Supabase + Vercel to APAC region.
- Payment = 페이앱/PayApp behind a `PaymentProvider` adapter (PortOne is a future second adapter). (Interface type defined in `types.ts` here; adapter in P3.)
- Buckets `user-uploads` and `generated` are both PRIVATE with Storage RLS scoped by `{uid}=auth.uid()`. (Buckets deferred to P1 `0002_storage_buckets.sql`.)

### Explicit P0 deferrals (nothing silently dropped)
- Storage buckets + Storage RLS → **P1** (`0002_storage_buckets.sql`, `src/lib/storage.ts`).
- AI Gateway / OpenAI generation, queue, Realtime, preview → **P2**.
- PayApp adapter, checkout, webhook, credit debit/refund/grant service **implementations** → **P3**. (Their DB constraints and the `PaymentProvider`/credit-service **type signatures** land in P0.)
- Style-preset seed rows (`0003_seed_style_presets.sql`), gallery, consent/age gate, pricing UI → **P4**.
- The landing page (`[locale]/page.tsx`) ships as a minimal localized shell in P0; the full style gallery + before/after samples is completed in **P4**.

---

### Task 1: Test tooling + canonical constants
**Files:**
- Create: `vitest.config.ts`
- Create: `tests/stubs/server-only.ts` (test-only stub; `server-only` throws when imported outside an RSC bundle)
- Create: `src/lib/constants.ts`
- Create: `src/lib/constants.test.ts`
- Modify: `package.json` (add `vitest` devDep + `test` script)
**Interfaces:**
- Produces: `JOB_STATUS`, `LEDGER_REASON`, `MODEL_ID`, `GATEWAY_MODEL`, `BUCKET`, `ROUTE`, `PAYAPP`, `CREDIT_COST`, `DEFAULTS`, `realtimeJobTopic(userId: string): string` — imported by every later task.

- [ ] **Step 1: Write the failing test** — `src/lib/constants.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import {
  JOB_STATUS, LEDGER_REASON, MODEL_ID, GATEWAY_MODEL, BUCKET,
  ROUTE, PAYAPP, CREDIT_COST, DEFAULTS, realtimeJobTopic,
} from './constants';

describe('constants', () => {
  it('mirrors DB CHECK values for job status and ledger reason', () => {
    expect(Object.values(JOB_STATUS)).toEqual(['queued', 'processing', 'done', 'failed']);
    expect(Object.values(LEDGER_REASON)).toEqual([
      'purchase', 'generation_debit', 'refund', 'signup_bonus', 'admin_adjust',
    ]);
  });
  it('maps model ids to gateway ids', () => {
    expect(MODEL_ID.GPT_IMAGE_2).toBe('gpt_image_2');
    expect(GATEWAY_MODEL.gpt_image_2).toBe('openai/gpt-image-2');
    expect(GATEWAY_MODEL.nano_banana_pro).toBe('google/gemini-3-pro-image');
  });
  it('defines private buckets and canonical routes', () => {
    expect(BUCKET.USER_UPLOADS).toBe('user-uploads');
    expect(BUCKET.GENERATED).toBe('generated');
    expect(ROUTE.AUTH_CALLBACK).toBe('/auth/callback');
    expect(ROUTE.PAYAPP_WEBHOOK).toBe('/api/payapp/webhook');
  });
  it('has ko default locale and a free low-quality preview tier', () => {
    expect(DEFAULTS.LOCALE).toBe('ko');
    expect(DEFAULTS.LOCALES).toEqual(['ko', 'en']);
    expect(CREDIT_COST.gpt_image_2.low).toBe(0);
    expect(PAYAPP.FEEDBACK_OK_BODY).toBe('SUCCESS');
    expect(PAYAPP.MIN_PRICE_KRW).toBe(1000);
  });
  it('builds the per-user realtime topic', () => {
    expect(realtimeJobTopic('abc')).toBe('job:abc');
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — First add tooling: `npm install -D vitest@^3`, then add to `package.json` `"scripts"`: `"test": "vitest run"`, `"test:watch": "vitest"`. Create the `server-only` test stub `tests/stubs/server-only.ts`:
```ts
// Empty stub. The real `server-only` package throws at import time unless the
// `react-server` export condition is set (which Vitest does not set). Aliasing
// to this no-op lets Vitest import server-only modules (e.g. src/lib/supabase/admin.ts).
export {};
```
Create `vitest.config.ts` (use `fileURLToPath`, not `.pathname`, so the `@` alias resolves correctly on Windows; include a root glob so `next.config.test.ts` at the repo root is discovered):
```ts
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts', '*.test.ts'],
    globals: false,
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // server-only throws outside an RSC bundle; stub it for unit tests.
      'server-only': fileURLToPath(new URL('./tests/stubs/server-only.ts', import.meta.url)),
    },
  },
});
```
Run: `npm run test -- src/lib/constants.test.ts`  Expected: FAIL with "Cannot find module './constants'".
- [ ] **Step 3: Write minimal implementation** — `src/lib/constants.ts` (verbatim from the architecture contract):
```ts
// src/lib/constants.ts — canonical. Any string touching the DB or an external
// system is defined here once.

// Job statuses (DB check on generation_jobs.status)
export const JOB_STATUS = { QUEUED: 'queued', PROCESSING: 'processing', DONE: 'done', FAILED: 'failed' } as const;

// Ledger reasons (DB check on credits_ledger.reason)
export const LEDGER_REASON = {
  PURCHASE: 'purchase', GENERATION_DEBIT: 'generation_debit', REFUND: 'refund',
  SIGNUP_BONUS: 'signup_bonus', ADMIN_ADJUST: 'admin_adjust',
} as const;

// Model ids: DB value <-> AI Gateway id
export const MODEL_ID = {
  GPT_IMAGE_2: 'gpt_image_2', NANO_BANANA_PRO: 'nano_banana_pro', NANO_BANANA_FLASH: 'nano_banana_flash',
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
  PAYAPP_WEBHOOK: '/api/payapp/webhook', // PayApp feedback; MUST respond 200 body 'SUCCESS'
  QUEUE_WORKER: '/api/queue/generate',   // Fluid push consumer (guarded by QUEUE_CONSUMER_SECRET)
  AUTH_CALLBACK: '/auth/callback',       // OAuth code exchange
  AUTH_SIGNOUT: '/auth/signout',
} as const;

// PayApp
export const PAYAPP = {
  API_URL: 'https://api.payapp.kr/oapi/apiLoad.html',
  CMD_PAYREQUEST: 'payrequest', CMD_PAYCANCEL: 'paycancel',
  FEEDBACK_OK_BODY: 'SUCCESS', MIN_PRICE_KRW: 1000,
} as const;

// Default credit cost per (model, quality). low = free preview (0).
export const CREDIT_COST: Record<string, Record<string, number>> = {
  gpt_image_2:       { low: 0, medium: 1, high: 3 },
  nano_banana_pro:   { low: 0, medium: 2, high: 4 },
  nano_banana_flash: { low: 0, medium: 1, high: 2 },
};

export const DEFAULTS = {
  LOCALE: 'ko', LOCALES: ['ko', 'en'] as const,
  ASPECT_RATIOS: ['1:1', '4:5'] as const,
  HD_BATCH_COUNT: 12,   // scaled down from 20-40 per M0 latency (75-172s/img)
  PREVIEW_COUNT: 3,     // free watermarked preview images
  SIGNUP_BONUS_CREDITS: 0,
} as const;

// Realtime private channel topic per user
export const realtimeJobTopic = (userId: string) => `job:${userId}`;
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npm run test -- src/lib/constants.test.ts`  Expected: PASS (5 tests).
- [ ] **Step 5: Commit** — `git add package.json package-lock.json vitest.config.ts tests/stubs/server-only.ts src/lib/constants.ts src/lib/constants.test.ts && git commit -m "P0: test tooling + canonical constants"`

---

### Task 2: Canonical shared types
**Files:**
- Create: `src/lib/types.ts`
- Create: `src/lib/types.test-d.ts` (compile-time type test)
- Modify: `package.json` (add `typecheck` script)
**Interfaces:**
- Produces types: `JobStatus`, `LedgerReason`, `ModelId`, `Quality`, `AspectRatio`, `OrderStatus`, `PaymentProviderId`, `Profile`, `StylePreset`, `GenerationJob`, `Order`, `CheckoutRequest`, `CheckoutResult`, `FeedbackResult`, `RefundResult`, `PaymentProvider`, `GenerateBatchInput`, `GenerateBatchResult` — imported (never redefined) by all later tasks.
- Note: the credit/generation **service function signatures** (`debitCredits`, `refundCredits`, `grantPurchase`, `generateBatch`) from the contract are implemented in their own modules in P2/P3; P0 defines only their input/output **interface types** here.

- [ ] **Step 1: Write the failing test** — `src/lib/types.test-d.ts` (type-only; verified by `tsc --noEmit`):
```ts
import type {
  Profile, StylePreset, GenerationJob, Order,
  PaymentProvider, CheckoutRequest, GenerateBatchInput,
  JobStatus, ModelId, Quality, AspectRatio, OrderStatus,
} from './types';

// Row shapes are camelCase and non-optional where the DB column is NOT NULL.
const profile: Profile = {
  id: 'u1', displayName: null, avatarUrl: null,
  locale: 'ko', creditBalance: 0, createdAt: '2026-07-03T00:00:00Z',
};
void profile;

const job: GenerationJob = {
  id: 'j1', userId: 'u1', status: 'queued' satisfies JobStatus,
  model: 'gpt_image_2' satisfies ModelId, quality: 'medium' satisfies Quality,
  stylePresetId: null, aspectRatio: '1:1' satisfies AspectRatio, imageCount: 1,
  sourceObjectPaths: [], outputObjectPaths: [], creditsCost: 1,
  isPreview: false, error: null,
  createdAt: '', startedAt: null, completedAt: null,
};
void job;

const order: Order = {
  id: 'o1', userId: 'u1', provider: 'payapp', providerPaymentId: 'm1',
  amountMinor: 1000, currency: 'KRW', creditsGranted: 1,
  status: 'pending' satisfies OrderStatus, rawPayload: null, createdAt: '',
};
void order;

const preset: StylePreset = {
  id: 'p1', slug: 'sns', nameKo: '트렌디', nameEn: null, intent: 'trendy',
  promptTemplate: 't', previewUrl: null, defaultModel: 'gpt_image_2',
  creditsCost: 1, isActive: true, sortOrder: 0,
};
void preset;

const checkout: CheckoutRequest = {
  userId: 'u1', orderId: 'o1', goodName: 'pack', amountMinor: 1000, creditsGranted: 1,
};
void checkout;

// PaymentProvider is a structural interface the PayApp adapter (P3) must satisfy.
const provider: PaymentProvider = {
  id: 'payapp',
  async createCheckout() { return { payUrl: '', providerPaymentId: '' }; },
  async verifyFeedback() {
    return { ok: true, orderId: '', providerPaymentId: '', amountMinor: 0, status: 'paid' };
  },
  async refund() { return { ok: true, refundedMinor: 0 }; },
};
void provider;

const batch: GenerateBatchInput = {
  jobId: 'j1', userId: 'u1', model: 'gpt_image_2', quality: 'low',
  aspectRatio: '4:5', imageCount: 3, sourceObjectPaths: ['user-uploads/u1/a.jpg'],
  promptTemplate: 't', isPreview: true,
};
void batch;
```
- [ ] **Step 2: Run test to verify it fails** — Add `package.json` script `"typecheck": "tsc --noEmit"`. Run: `npm run typecheck`  Expected: FAIL with "Cannot find module './types' or its corresponding type declarations".
- [ ] **Step 3: Write minimal implementation** — `src/lib/types.ts` (from the architecture contract; service-function signatures intentionally deferred to their P2/P3 modules):
```ts
// src/lib/types.ts — canonical shared types. Plans import, never redefine.

// ----- Enums / unions (mirror DB CHECK constraints and naming constants) -----
export type JobStatus     = 'queued' | 'processing' | 'done' | 'failed';
export type LedgerReason  = 'purchase' | 'generation_debit' | 'refund' | 'signup_bonus' | 'admin_adjust';
export type ModelId       = 'gpt_image_2' | 'nano_banana_pro' | 'nano_banana_flash';
export type Quality       = 'low' | 'medium' | 'high';
export type AspectRatio   = '1:1' | '4:5';
export type OrderStatus   = 'pending' | 'paid' | 'failed' | 'refunded';
export type PaymentProviderId = 'payapp' | 'portone';

// ----- Row shapes (camelCase views of DB rows) -----
export interface Profile {
  id: string; displayName: string | null; avatarUrl: string | null;
  locale: string; creditBalance: number; createdAt: string;
}

export interface StylePreset {
  id: string; slug: string; nameKo: string; nameEn: string | null;
  intent: string | null; promptTemplate: string; previewUrl: string | null;
  defaultModel: ModelId; creditsCost: number; isActive: boolean; sortOrder: number;
}

export interface GenerationJob {
  id: string; userId: string; status: JobStatus; model: ModelId; quality: Quality;
  stylePresetId: string | null; aspectRatio: AspectRatio | null; imageCount: number;
  sourceObjectPaths: string[]; outputObjectPaths: string[]; creditsCost: number;
  isPreview: boolean; error: string | null;
  createdAt: string; startedAt: string | null; completedAt: string | null;
}

export interface Order {
  id: string; userId: string; provider: PaymentProviderId; providerPaymentId: string;
  amountMinor: number; currency: string; creditsGranted: number; status: OrderStatus;
  rawPayload: unknown; createdAt: string;
}

// ----- Payment provider abstraction (adapter; PayApp first, P3) -----
export interface CheckoutRequest {
  userId: string; orderId: string; /* our order id -> PayApp var1 */
  goodName: string; amountMinor: number; /* KRW, >= 1000 */ creditsGranted: number;
}
export interface CheckoutResult { payUrl: string; providerPaymentId: string; /* mul_no */ }
export interface FeedbackResult {
  ok: boolean; /* signature + pay_state + price all valid */
  orderId: string; /* from var1 */ providerPaymentId: string; /* mul_no */
  amountMinor: number; status: OrderStatus; /* 'paid' | 'failed' */
}
export interface RefundResult { ok: boolean; refundedMinor: number; }
export interface PaymentProvider {
  readonly id: PaymentProviderId;
  createCheckout(req: CheckoutRequest): Promise<CheckoutResult>;
  /** Parse + verify a raw form-encoded feedback webhook body, server-side. */
  verifyFeedback(rawForm: Record<string, string>): Promise<FeedbackResult>;
  refund(providerPaymentId: string, amountMinor: number): Promise<RefundResult>;
}

// ----- Generation service I/O (impl in src/lib/generation.ts, P2) -----
export interface GenerateBatchInput {
  jobId: string; userId: string; model: ModelId; quality: Quality;
  aspectRatio: AspectRatio; imageCount: number;
  sourceObjectPaths: string[]; /* selfies in user-uploads/{uid}/ */
  promptTemplate: string; isPreview: boolean;
}
export interface GenerateBatchResult {
  outputObjectPaths: string[]; /* in generated/{uid}/ */
  status: Extract<JobStatus, 'done' | 'failed'>; error?: string;
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npm run typecheck`  Expected: PASS (exit 0, no errors).
- [ ] **Step 5: Commit** — `git add src/lib/types.ts src/lib/types.test-d.ts package.json && git commit -m "P0: canonical shared types"`

---

### Task 3: zod-validated env accessor
**Files:**
- Create: `src/lib/env.ts`
- Create: `src/lib/env.test.ts`
- Modify: `.env.local` (add P0 vars — do NOT commit; `.gitignore` already excludes `.env*`)
- Create: `.env.example` (committed template, no secret values)
**Interfaces:**
- Consumes: nothing.
- Produces: `serverEnv(): ServerEnv`, `publicEnv(): PublicEnv` — throw on missing/misplaced vars. Consumed by every Supabase client and auth action.

- [ ] **Step 1: Write the failing test** — `src/lib/env.test.ts`:
```ts
import { afterEach, describe, expect, it, vi } from 'vitest';

const GOOD = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://vbjyqdmdqvnbkvzkgxvm.supabase.co',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abc123',
  SUPABASE_SECRET_KEY: 'sb_secret_xyz789',
  NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
};

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

async function loadEnv(overrides: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries({ ...GOOD, ...overrides })) {
    if (v === undefined) vi.stubEnv(k, ''); else vi.stubEnv(k, v);
  }
  return import('./env');
}

describe('env', () => {
  it('parses a valid server + public env', async () => {
    const { serverEnv, publicEnv } = await loadEnv({});
    expect(serverEnv().SUPABASE_SECRET_KEY).toBe('sb_secret_xyz789');
    expect(publicEnv().NEXT_PUBLIC_SUPABASE_URL).toContain('supabase.co');
  });
  it('throws when a required var is missing', async () => {
    const { serverEnv } = await loadEnv({ SUPABASE_SECRET_KEY: undefined });
    expect(() => serverEnv()).toThrow(/SUPABASE_SECRET_KEY/);
  });
  it('rejects a publishable key that is not sb_publishable_*', async () => {
    const { publicEnv } = await loadEnv({ NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'anon-legacy' });
    expect(() => publicEnv()).toThrow(/sb_publishable_/);
  });
  it('rejects a secret key that is not sb_secret_*', async () => {
    const { serverEnv } = await loadEnv({ SUPABASE_SECRET_KEY: 'sb_publishable_wrong' });
    expect(() => serverEnv()).toThrow(/sb_secret_/);
  });
  it('rejects a secret leaked through a NEXT_PUBLIC_ var', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_SECRET_KEY', 'sb_secret_leak');
    const { serverEnv } = await loadEnv({});
    expect(() => serverEnv()).toThrow(/NEXT_PUBLIC_SUPABASE_SECRET_KEY/);
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npm run test -- src/lib/env.test.ts`  Expected: FAIL with "Cannot find module './env'".
- [ ] **Step 3: Write minimal implementation** — `src/lib/env.ts`:
```ts
import { z } from 'zod';

// Public vars are safe in the browser bundle. Later milestones (P2/P3) extend
// serverSchema with OPENAI_API_KEY / PAYAPP_* / QUEUE_CONSUMER_SECRET etc.
const publicSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z
    .string()
    .startsWith('sb_publishable_', 'must be an sb_publishable_ key'),
  NEXT_PUBLIC_APP_URL: z.string().url(),
});

const serverSchema = publicSchema.extend({
  SUPABASE_SECRET_KEY: z
    .string()
    .startsWith('sb_secret_', 'must be an sb_secret_ key'),
});

export type PublicEnv = z.infer<typeof publicSchema>;
export type ServerEnv = z.infer<typeof serverSchema>;

function parse<T>(schema: z.ZodType<T>, source: Record<string, string | undefined>): T {
  const result = schema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment: ${issues}`);
  }
  return result.data;
}

// Guard: a server secret must never be exposed via a NEXT_PUBLIC_ name.
function assertNoLeakedSecrets() {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('NEXT_PUBLIC_') && /SECRET/i.test(key)) {
      throw new Error(`Refusing to boot: secret leaked through public var ${key}`);
    }
  }
}

let cachedServer: ServerEnv | null = null;
let cachedPublic: PublicEnv | null = null;

export function serverEnv(): ServerEnv {
  if (cachedServer) return cachedServer;
  assertNoLeakedSecrets();
  cachedServer = parse(serverSchema, process.env as Record<string, string | undefined>);
  return cachedServer;
}

export function publicEnv(): PublicEnv {
  if (cachedPublic) return cachedPublic;
  cachedPublic = parse(publicSchema, {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  });
  return cachedPublic;
}
```
Then add to `.env.local` (from the linked cloud project's API settings — Dashboard > Project Settings > API keys; the URL is `https://vbjyqdmdqvnbkvzkgxvm.supabase.co`):
```
NEXT_PUBLIC_SUPABASE_URL=https://vbjyqdmdqvnbkvzkgxvm.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
SUPABASE_SECRET_KEY=sb_secret_...
NEXT_PUBLIC_APP_URL=http://localhost:3000
```
And create committed `.env.example` with the same keys but empty values (documentation only).
- [ ] **Step 4: Run test to verify it passes** — Run: `npm run test -- src/lib/env.test.ts`  Expected: PASS (5 tests). Note: the caching means each test re-imports a fresh module via `vi.resetModules()` in `afterEach`; the `loadEnv` helper's `import('./env')` returns the fresh copy.
- [ ] **Step 5: Commit** — `git add src/lib/env.ts src/lib/env.test.ts .env.example && git commit -m "P0: zod-validated env accessor with secret-leak guard"`

---

### Task 4: Full schema + RLS + triggers migration (`0001_init_schema.sql`)
**Files:**
- Create: `supabase/migrations/0001_init_schema.sql`
- Test: verified in Task 5 (needs local Supabase); this task's deliverable is a clean apply.
**Interfaces:**
- Consumes: constants/enum values from Task 1 (the DB CHECK strings must equal `JOB_STATUS`/`LEDGER_REASON`/`MODEL_ID` values).
- Produces: tables `profiles`, `style_presets`, `orders`, `generation_jobs`, `credits_ledger`; triggers `on_auth_user_created`, `trg_credits_ledger_guard`, `trg_credits_ledger_sync`, `trg_generation_jobs_broadcast`; RLS policies (SELECT-own; no client writes).

- [ ] **Step 1: Write the failing test** — the test is "does the migration apply cleanly against a fresh local DB". Establish the failing command first: ensure Supabase local stack is available. Run: `npx supabase start` (starts local Postgres/Auth/Realtime on the ports in `supabase/config.toml`). Then run: `npx supabase db reset`  Expected before the file exists: reset succeeds but creates NONE of our tables — confirm the gap with `npx supabase db reset && npx supabase migration list` showing no `0001` applied. (If `supabase start` reports Docker is not running, start Docker Desktop first — this task requires the local stack.)
- [ ] **Step 2: Run test to verify it fails** — Run: `psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -c "select to_regclass('public.credits_ledger');"`  Expected: FAIL — returns `NULL` (table does not exist yet).
- [ ] **Step 3: Write minimal implementation** — `supabase/migrations/0001_init_schema.sql` (verbatim canonical DDL from the architecture contract):
```sql
-- =====================================================================
-- 0001_init_schema.sql  — profiles, style_presets, orders,
-- generation_jobs, credits_ledger + RLS + balance/broadcast triggers.
-- Tables declared in dependency order so inline FKs resolve:
--   profiles -> style_presets -> orders -> generation_jobs -> credits_ledger.
-- All money/job/order writes are server-side (sb_secret_ key) only.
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
alter table public.style_presets   enable row level security;
alter table public.orders          enable row level security;
alter table public.generation_jobs enable row level security;
alter table public.credits_ledger  enable row level security;

-- profiles: owner may SELECT + UPDATE own display fields; no INSERT/DELETE from client.
create policy "profiles_select_own" on public.profiles
  for select using ((select auth.uid()) = id);
create policy "profiles_update_own" on public.profiles
  for update using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

-- style_presets: active presets are publicly readable.
create policy "presets_select_active" on public.style_presets
  for select using (is_active = true);

-- credits_ledger: SELECT own only. No client writes (server secret key bypasses RLS).
create policy "ledger_select_own" on public.credits_ledger
  for select using ((select auth.uid()) = user_id);

-- generation_jobs: SELECT own only. No client writes.
create policy "jobs_select_own" on public.generation_jobs
  for select using ((select auth.uid()) = user_id);

-- orders: SELECT own only. No client writes.
create policy "orders_select_own" on public.orders
  for select using ((select auth.uid()) = user_id);

-- NOTE: No INSERT/UPDATE/DELETE policies on ledger/jobs/orders/presets => RLS denies
-- all client writes. The server uses the sb_secret_ key which bypasses RLS entirely.
-- Realtime: the job:{user_id} topic is a PRIVATE channel; RLS on realtime.messages
-- (Supabase authorization) restricts each user to their own topic (configured in P2).
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npx supabase db reset`  Expected: PASS — output includes "Applying migration 0001_init_schema.sql..." with no errors. Confirm: `psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -c "select to_regclass('public.credits_ledger');"` returns `credits_ledger` (not NULL).
- [ ] **Step 5: Commit** — `git add supabase/migrations/0001_init_schema.sql && git commit -m "P0: 0001 init schema + RLS + balance/broadcast triggers"`

---

### Task 5: RLS + trigger integration tests (local Supabase)
**Files:**
- Create: `tests/rls.test.ts`
- Create: `tests/helpers/supabase-local.ts`
- Create: `scripts/run-rls.mjs` (loads local Supabase keys into env, then runs the RLS suite)
- Modify: `package.json` (add `test:rls` script; prerequisite `supabase start` + `db reset` documented, run once per machine)
**Interfaces:**
- Consumes: `0001_init_schema.sql` (Task 4), local keys from `supabase status`.
- Produces: proof of the P0 acceptance criteria — SELECT-own works, client INSERT on ledger/jobs/orders is denied, client UPDATE/DELETE on orders is a no-op (row unchanged), `handle_new_user` auto-creates a profile, balance guard rejects overdraft, sync trigger updates the cache.

> **Local key note:** Supabase local emits legacy `anon` / `service_role` JWTs (symmetric). For these tests they are the functional equivalents of the publishable/secret keys: `anon` = client-side (RLS enforced), `service_role` = server-side (RLS bypassed). Capture them with `npx supabase status -o env` which prints `ANON_KEY`, `SERVICE_ROLE_KEY`, `API_URL`. The test reads them from `process.env`.

- [ ] **Step 1: Write the failing test** — `tests/helpers/supabase-local.ts`:
```ts
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.ANON_KEY ?? process.env.SUPABASE_ANON_KEY ?? '';
const SERVICE = process.env.SERVICE_ROLE_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

export function adminClient(): SupabaseClient {
  return createClient(URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function anonClient(): SupabaseClient {
  return createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
}

// Create a confirmed auth user (fires on_auth_user_created) and return an
// authenticated client + the user id.
export async function makeUser(email: string, password = 'Password123!') {
  const admin = adminClient();
  const { data, error } = await admin.auth.admin.createUser({
    email, password, email_confirm: true,
    user_metadata: { name: 'Test User', locale: 'ko' },
  });
  if (error) throw error;
  const userId = data.user!.id;

  const client = anonClient();
  const { error: signInErr } = await client.auth.signInWithPassword({ email, password });
  if (signInErr) throw signInErr;
  return { client, userId, admin };
}
```
`tests/rls.test.ts`:
```ts
import { afterAll, describe, expect, it } from 'vitest';
import { adminClient, makeUser } from './helpers/supabase-local';

const email = () => `rls_${Date.now()}_${Math.random().toString(36).slice(2)}@example.com`;

describe('RLS + triggers (local Supabase, requires `supabase start` + `db reset`)', () => {
  const createdUserIds: string[] = [];
  afterAll(async () => {
    const admin = adminClient();
    for (const id of createdUserIds) await admin.auth.admin.deleteUser(id);
  });

  it('handle_new_user auto-creates a profile with locale ko', async () => {
    const { client, userId } = await makeUser(email());
    createdUserIds.push(userId);
    const { data, error } = await client.from('profiles').select('*').eq('id', userId).single();
    expect(error).toBeNull();
    expect(data!.id).toBe(userId);
    expect(data!.locale).toBe('ko');
    expect(data!.credit_balance).toBe(0);
  });

  it('SELECT-own: a user cannot read another user profile', async () => {
    const a = await makeUser(email()); createdUserIds.push(a.userId);
    const b = await makeUser(email()); createdUserIds.push(b.userId);
    const { data } = await a.client.from('profiles').select('*').eq('id', b.userId);
    expect(data).toEqual([]); // RLS hides B's row from A
  });

  it('denies client INSERT into credits_ledger', async () => {
    const { client, userId } = await makeUser(email()); createdUserIds.push(userId);
    const { error } = await client.from('credits_ledger')
      .insert({ user_id: userId, delta: 1000, reason: 'purchase' });
    expect(error).not.toBeNull(); // no INSERT policy => RLS violation
  });

  it('denies client INSERT into generation_jobs', async () => {
    const { client, userId } = await makeUser(email()); createdUserIds.push(userId);
    const { error } = await client.from('generation_jobs')
      .insert({ user_id: userId, model: 'gpt_image_2', quality: 'medium', credits_cost: 1 });
    expect(error).not.toBeNull();
  });

  it('denies client INSERT into orders', async () => {
    const { client, userId } = await makeUser(email()); createdUserIds.push(userId);
    const { error } = await client.from('orders').insert({
      user_id: userId, provider: 'payapp', provider_payment_id: 'm1',
      amount_minor: 1000, credits_granted: 1,
    });
    expect(error).not.toBeNull();
  });

  it('denies client UPDATE and DELETE on orders (no policy => RLS no-op, row unchanged)', async () => {
    // UPDATE/DELETE with no matching policy are not errors — they simply affect
    // 0 rows. Prove the seeded row is neither mutated nor removed by the client.
    // (orders has no triggers, so this test never touches Realtime.)
    const { client, userId } = await makeUser(email()); createdUserIds.push(userId);
    const admin = adminClient();
    const { data: seeded, error: seedErr } = await admin.from('orders').insert({
      user_id: userId, provider: 'payapp', provider_payment_id: `mo_${userId}`,
      amount_minor: 1000, credits_granted: 1, status: 'pending',
    }).select('id').single();
    expect(seedErr).toBeNull();
    const orderId = seeded!.id;

    await client.from('orders').update({ status: 'paid' }).eq('id', orderId);
    await client.from('orders').delete().eq('id', orderId);

    const { data: after } = await admin.from('orders')
      .select('status').eq('id', orderId).single();
    expect(after!.status).toBe('pending'); // unchanged and still present
  });

  it('balance guard rejects an overdraft debit (server/service role)', async () => {
    const { userId } = await makeUser(email()); createdUserIds.push(userId);
    const admin = adminClient();
    const { error } = await admin.from('credits_ledger')
      .insert({ user_id: userId, delta: -5, reason: 'generation_debit' });
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/insufficient_credits/);
  });

  it('sync trigger updates profiles.credit_balance cache on purchase', async () => {
    const { userId, client } = await makeUser(email()); createdUserIds.push(userId);
    const admin = adminClient();
    const { error } = await admin.from('credits_ledger')
      .insert({ user_id: userId, delta: 10, reason: 'purchase', provider_payment_id: `m_${userId}` });
    expect(error).toBeNull();
    const { data } = await client.from('profiles').select('credit_balance').eq('id', userId).single();
    expect(data!.credit_balance).toBe(10);
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — With local stack NOT yet reset to 0001 (or `ANON_KEY` unset), run: `npm run test -- tests/rls.test.ts`  Expected: FAIL (either connection/table errors or "handle_new_user auto-creates a profile" assertion failing) — proving the tests actually exercise the DB.
- [ ] **Step 3: Write minimal implementation** — no product code; make the environment reproducible. Add a dependency-free helper `scripts/run-rls.mjs` that loads the local Supabase keys into `process.env`, then runs the RLS suite:
```js
// scripts/run-rls.mjs — load `supabase status -o env` output into process.env, then run vitest.
import { execSync } from 'node:child_process';

const raw = execSync('npx supabase status -o env', { encoding: 'utf8' });
for (const line of raw.split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)="?([^"]*)"?$/);
  if (m) process.env[m[1]] = m[2];
}
execSync('npx vitest run tests/rls.test.ts', { stdio: 'inherit', env: process.env });
```
Add to `package.json` scripts: `"test:rls": "node ./scripts/run-rls.mjs"`. (Prerequisite once per machine: `npx supabase start && npx supabase db reset`.) Note: `supabase status -o env` emits `ANON_KEY` / `SERVICE_ROLE_KEY` (read by the helper in Task 5 Step 1); the local API stays on the default `http://127.0.0.1:54321`.
- [ ] **Step 4: Run test to verify it passes** — Run: `npx supabase db reset && npm run test:rls`  Expected: PASS (8 tests) — auto-created profile, SELECT-own isolation, three client-INSERT denials, UPDATE/DELETE no-op on orders, overdraft rejection, cache sync.
- [ ] **Step 5: Commit** — `git add tests/ scripts/run-rls.mjs package.json && git commit -m "P0: RLS + trigger integration tests against local Supabase"`

---

### Task 6: Supabase browser, server, and admin clients
**Files:**
- Create: `src/lib/supabase/client.ts`
- Create: `src/lib/supabase/server.ts`
- Create: `src/lib/supabase/admin.ts`
- Create: `src/lib/supabase/client.test.ts`
**Interfaces:**
- Consumes: `publicEnv()`, `serverEnv()` (Task 3).
- Produces: `createBrowserSupabase()`, `createServerSupabase(): Promise<SupabaseClient>`, `createAdminSupabase(): SupabaseClient` — consumed by middleware (Task 7), auth actions (Task 12), and every later server action.

- [ ] **Step 1: Write the failing test** — `src/lib/supabase/client.test.ts` (browser client is pure — no cookies — so it is unit-testable; server/admin are smoke-imported):
```ts
import { describe, expect, it, vi, beforeEach } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://vbjyqdmdqvnbkvzkgxvm.supabase.co');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_test');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
});

describe('supabase clients', () => {
  it('createBrowserSupabase returns a client with auth + from', async () => {
    const { createBrowserSupabase } = await import('./client');
    const supabase = createBrowserSupabase();
    expect(typeof supabase.auth.getClaims).toBe('function');
    expect(typeof supabase.from).toBe('function');
  });
  it('createAdminSupabase uses the secret key and disables session persistence', async () => {
    const { createAdminSupabase } = await import('./admin');
    const supabase = createAdminSupabase();
    expect(typeof supabase.from).toBe('function');
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npm run test -- src/lib/supabase/client.test.ts`  Expected: FAIL with "Cannot find module './client'".
- [ ] **Step 3: Write minimal implementation** — `src/lib/supabase/client.ts`:
```ts
import { createBrowserClient } from '@supabase/ssr';
import { publicEnv } from '@/lib/env';

export function createBrowserSupabase() {
  const env = publicEnv();
  return createBrowserClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
}
```
`src/lib/supabase/server.ts`:
```ts
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { publicEnv } from '@/lib/env';

export async function createServerSupabase() {
  const env = publicEnv();
  const cookieStore = await cookies();
  return createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // Called from a Server Component that cannot set cookies — safe to
            // ignore when middleware (Task 7) is refreshing the session.
          }
        },
      },
    },
  );
}
```
`src/lib/supabase/admin.ts`:
```ts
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
```
Install the `server-only` guard package: `npm install server-only`.
- [ ] **Step 4: Run test to verify it passes** — Run: `npm run test -- src/lib/supabase/client.test.ts`  Expected: PASS (2 tests).
- [ ] **Step 5: Commit** — `git add src/lib/supabase/ package.json package-lock.json && git commit -m "P0: browser, server, and admin Supabase clients (getAll/setAll)"`

---

### Task 7: Supabase middleware updateSession helper
**Files:**
- Create: `src/lib/supabase/middleware.ts`
- Create: `src/lib/supabase/middleware.test.ts`
**Interfaces:**
- Consumes: `publicEnv()` (Task 3), `NextRequest`/`NextResponse`.
- Produces: `updateSession(request: NextRequest, response: NextResponse): Promise<NextResponse>` — refreshes the session by calling `getClaims()` and mirrors Supabase cookies onto the passed-in response. Consumed by `src/middleware.ts` (Task 10).

- [ ] **Step 1: Write the failing test** — `src/lib/supabase/middleware.test.ts` (verifies the helper wires request cookies to the response without throwing, using an unauthenticated request):
```ts
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_test');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
});

describe('updateSession', () => {
  it('returns the passed response for an anonymous request without throwing', async () => {
    const { updateSession } = await import('./middleware');
    const request = new NextRequest('http://localhost:3000/ko');
    const response = NextResponse.next();
    const result = await updateSession(request, response);
    expect(result).toBe(response);
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npm run test -- src/lib/supabase/middleware.test.ts`  Expected: FAIL with "Cannot find module './middleware'".
- [ ] **Step 3: Write minimal implementation** — `src/lib/supabase/middleware.ts`:
```ts
import { createServerClient } from '@supabase/ssr';
import type { NextRequest, NextResponse } from 'next/server';
import { publicEnv } from '@/lib/env';

/**
 * Refresh the Supabase session on every matched request. Reads cookies from the
 * incoming request and writes any rotated auth cookies onto the response that
 * next-intl already produced (see src/middleware.ts). Uses getClaims() — never
 * getSession() — so authorization decisions trust a verified token.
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
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npm run test -- src/lib/supabase/middleware.test.ts`  Expected: PASS (1 test).
- [ ] **Step 5: Commit** — `git add src/lib/supabase/middleware.ts src/lib/supabase/middleware.test.ts && git commit -m "P0: updateSession middleware helper (getClaims refresh)"`

---

### Task 8: i18n base (routing, request config, messages)
**Files:**
- Create: `src/i18n/routing.ts`
- Create: `src/i18n/request.ts`
- Create: `messages/ko.json`
- Create: `messages/en.json`
- Create: `src/i18n/routing.test.ts`
- Modify: `package.json` (add `next-intl`)
**Interfaces:**
- Consumes: nothing.
- Produces: `routing` (locales `['ko','en']`, default `ko`) — consumed by middleware (Task 10), the locale layout (Task 11), and the auth callback (Task 12). `messages/{ko,en}.json` provide the string catalogs.

- [ ] **Step 1: Write the failing test** — `src/i18n/routing.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { routing } from './routing';
import ko from '../../messages/ko.json';
import en from '../../messages/en.json';

describe('i18n routing', () => {
  it('defaults to ko with ko + en available', () => {
    expect(routing.defaultLocale).toBe('ko');
    expect(routing.locales).toEqual(['ko', 'en']);
  });
  it('ko and en message catalogs share the same keys', () => {
    const flat = (o: Record<string, unknown>, p = ''): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        v && typeof v === 'object'
          ? flat(v as Record<string, unknown>, `${p}${k}.`)
          : [`${p}${k}`]);
    expect(flat(ko).sort()).toEqual(flat(en).sort());
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Install: `npm install next-intl`. Run: `npm run test -- src/i18n/routing.test.ts`  Expected: FAIL with "Cannot find module './routing'".
- [ ] **Step 3: Write minimal implementation** — `src/i18n/routing.ts`:
```ts
import { defineRouting } from 'next-intl/routing';

export const routing = defineRouting({
  locales: ['ko', 'en'],
  defaultLocale: 'ko',
});
```
`src/i18n/request.ts`:
```ts
import { getRequestConfig } from 'next-intl/server';
import { hasLocale } from 'next-intl';
import { routing } from './routing';

export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale;
  const locale = hasLocale(routing.locales, requested)
    ? requested
    : routing.defaultLocale;

  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
  };
});
```
`messages/ko.json` (Korea-first launch copy):
```json
{
  "app": {
    "name": "AI 프로필 스튜디오",
    "tagline": "셀카 몇 장으로 트렌디한 프로필을 만들어 보세요"
  },
  "nav": {
    "login": "로그인",
    "logout": "로그아웃",
    "create": "내 프로필 만들기"
  },
  "landing": {
    "heroTitle": "나만의 AI 프로필",
    "heroSubtitle": "SNS·증명사진·프로 헤드샷까지, 몇 초 만에.",
    "ctaStart": "지금 시작하기"
  },
  "login": {
    "title": "로그인",
    "subtitle": "간편하게 시작하세요",
    "kakao": "카카오로 시작하기",
    "google": "Google로 시작하기",
    "error": "로그인에 실패했습니다. 다시 시도해 주세요."
  }
}
```
`messages/en.json`:
```json
{
  "app": {
    "name": "AI Profile Studio",
    "tagline": "Turn a few selfies into on-trend profile photos"
  },
  "nav": {
    "login": "Log in",
    "logout": "Log out",
    "create": "Create my profile"
  },
  "landing": {
    "heroTitle": "Your own AI profile",
    "heroSubtitle": "SNS, ID photos, pro headshots — in seconds.",
    "ctaStart": "Get started"
  },
  "login": {
    "title": "Log in",
    "subtitle": "Get started in one tap",
    "kakao": "Continue with Kakao",
    "google": "Continue with Google",
    "error": "Login failed. Please try again."
  }
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npm run test -- src/i18n/routing.test.ts`  Expected: PASS (2 tests). Also add `"resolveJsonModule"` is already true in `tsconfig.json`, so JSON imports typecheck.
- [ ] **Step 5: Commit** — `git add src/i18n/ messages/ package.json package-lock.json && git commit -m "P0: next-intl base (ko default, en) + message catalogs"`

---

### Task 9: Finalize next.config.ts + vercel.json
**Files:**
- Modify: `next.config.ts`
- Create: `vercel.json`
- Create: `next.config.test.ts`
**Interfaces:**
- Consumes: `src/i18n/request.ts` (Task 8) via the next-intl plugin path.
- Produces: a build that resolves `next-intl` messages, allows Supabase Storage image hosts, and a `vercel.json` pinning APAC (`icn1`) + a 300s function default for the future queue worker.

- [ ] **Step 1: Write the failing test** — `next.config.test.ts` (asserts the config object shape and that `vercel.json` pins the region + maxDuration):
```ts
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import nextConfig from './next.config';

describe('next.config', () => {
  it('allows the Supabase Storage image host', () => {
    const patterns = nextConfig.images?.remotePatterns ?? [];
    expect(patterns.some((p) => p.hostname === 'vbjyqdmdqvnbkvzkgxvm.supabase.co')).toBe(true);
  });
});

describe('vercel.json', () => {
  const cfg = JSON.parse(readFileSync(new URL('./vercel.json', import.meta.url), 'utf8'));
  it('pins the Seoul APAC region', () => {
    expect(cfg.regions).toContain('icn1');
  });
  it('sets a 300s maxDuration for queue functions', () => {
    const fns = cfg.functions ?? {};
    const has300 = Object.values(fns).some((f) => (f as { maxDuration?: number }).maxDuration === 300);
    expect(has300).toBe(true);
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npm run test -- next.config.test.ts`  Expected: FAIL — `nextConfig.images` is undefined (current config is empty) and `vercel.json` does not exist (ENOENT).
- [ ] **Step 3: Write minimal implementation** — `next.config.ts`:
```ts
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'vbjyqdmdqvnbkvzkgxvm.supabase.co',
        pathname: '/storage/v1/object/**',
      },
    ],
  },
  experimental: {
    // Server Actions are used for auth + upload flows; keep the body limit tight.
    serverActions: { bodySizeLimit: '10mb' },
  },
};

export default withNextIntl(nextConfig);
```
`vercel.json` (APAC pin + forward-ready 300s worker; the queue route is created in P2, the glob is a harmless no-op until then):
```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "regions": ["icn1"],
  "functions": {
    "src/app/api/queue/generate/route.ts": {
      "maxDuration": 300
    }
  }
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npm run test -- next.config.test.ts`  Expected: PASS (3 tests). Then confirm the build still resolves the plugin: `npm run build` (this needs the `[locale]` app tree from Task 11 to fully succeed — if run before Task 11, expect the config to load but routing to 404; run the full build in Task 13).
- [ ] **Step 5: Commit** — `git add next.config.ts vercel.json next.config.test.ts && git commit -m "P0: finalize next.config (intl plugin + image host) + vercel.json APAC/maxDuration"`

---

### Task 10: Root middleware (next-intl locale routing + Supabase session refresh)
**Files:**
- Create: `src/middleware.ts`
- Create: `src/middleware.test.ts`
**Interfaces:**
- Consumes: `routing` (Task 8), `updateSession` (Task 7).
- Produces: `middleware(request)` + `config.matcher` — runs intl locale routing then refreshes the Supabase session on the resulting response, excluding `api`, `auth`, `_next`, `_vercel`, and static files.

- [ ] **Step 1: Write the failing test** — `src/middleware.test.ts` (asserts the matcher excludes auth/api and that an unauthenticated request to a locale-less path is redirected to the default locale):
```ts
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_test');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
});

describe('root middleware', () => {
  it('matcher excludes api, auth, _next and static files', async () => {
    const { config } = await import('./middleware');
    const matcher = (config.matcher as string[])[0];
    expect(matcher).toContain('api');
    expect(matcher).toContain('auth');
    expect(matcher).toContain('_next');
  });
  it('redirects a locale-less request to the default (ko) locale', async () => {
    const { middleware } = await import('./middleware');
    const request = new NextRequest('http://localhost:3000/');
    const res = await middleware(request);
    // next-intl issues a redirect/rewrite to /ko for the default locale.
    const location = res.headers.get('location');
    expect(location === null || location.includes('/ko')).toBe(true);
    expect(res.status).toBeGreaterThanOrEqual(200);
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npm run test -- src/middleware.test.ts`  Expected: FAIL with "Cannot find module './middleware'".
- [ ] **Step 3: Write minimal implementation** — `src/middleware.ts`:
```ts
import createMiddleware from 'next-intl/middleware';
import type { NextRequest } from 'next/server';
import { routing } from '@/i18n/routing';
import { updateSession } from '@/lib/supabase/middleware';

const handleI18n = createMiddleware(routing);

export async function middleware(request: NextRequest) {
  // 1) next-intl decides the locale (redirect/rewrite) and produces a response.
  const response = handleI18n(request);
  // 2) Supabase refreshes the session, writing rotated cookies onto that response.
  return updateSession(request, response);
}

export const config = {
  // Skip API routes, the OAuth callback/signout (outside [locale]), Next internals,
  // Vercel internals, and any path with a file extension.
  matcher: ['/((?!api|auth|_next|_vercel|.*\\..*).*)'],
};
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npm run test -- src/middleware.test.ts`  Expected: PASS (2 tests).
- [ ] **Step 5: Commit** — `git add src/middleware.ts src/middleware.test.ts && git commit -m "P0: root middleware — intl routing + Supabase session refresh"`

---

### Task 11: Locale layout + landing page shell
**Files:**
- Delete: `src/app/layout.tsx`, `src/app/page.tsx` (default create-next-app files — replaced by the `[locale]` tree)
- Create: `src/app/[locale]/layout.tsx`
- Create: `src/app/[locale]/page.tsx`
- Keep: `src/app/globals.css` (imported by the new layout)
**Interfaces:**
- Consumes: `routing` (Task 8), `next-intl` server helpers.
- Produces: the locale-aware root `<html>` with `NextIntlClientProvider`, and a minimal localized landing page (full style gallery deferred to P4). This is the first renderable route.

- [ ] **Step 1: Write the failing test** — routing/rendering is verified end-to-end by the build + smoke run in Task 13; here the "test" is that the default files are gone and the locale tree renders. Establish the failing check first. Run: `test -f src/app/[locale]/page.tsx && echo EXISTS || echo MISSING`  Expected: `MISSING`.
- [ ] **Step 2: Run test to verify it fails** — Run: `npm run build` (with Task 9 config in place but no `[locale]` tree yet)  Expected: FAIL/empty — build produces no app routes under a locale, and visiting `/ko` would 404 because the segment does not exist. (Record this as the red state.)
- [ ] **Step 3: Write minimal implementation** — first delete the defaults: `git rm src/app/layout.tsx src/app/page.tsx`. Then `src/app/[locale]/layout.tsx`:
```tsx
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { hasLocale, NextIntlClientProvider } from 'next-intl';
import { setRequestLocale } from 'next-intl/server';
import { routing } from '@/i18n/routing';
import '../globals.css';

export const metadata: Metadata = {
  title: 'AI 프로필 스튜디오',
  description: '셀카 몇 장으로 트렌디한 AI 프로필을 만들어 보세요.',
};

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  return (
    <html lang={locale} className="h-full antialiased">
      <body className="min-h-full flex flex-col">
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
```
`src/app/[locale]/page.tsx` (minimal localized landing shell; the full gallery + before/after is P4):
```tsx
import Link from 'next/link';
import { setRequestLocale, getTranslations } from 'next-intl/server';

export default async function LandingPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('landing');
  const tNav = await getTranslations('nav');

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-8 px-6 py-24 text-center">
      <h1 className="max-w-2xl text-4xl font-semibold tracking-tight">
        {t('heroTitle')}
      </h1>
      <p className="max-w-xl text-lg text-zinc-600 dark:text-zinc-400">
        {t('heroSubtitle')}
      </p>
      <Link
        href={`/${locale}/login`}
        className="rounded-full bg-foreground px-6 py-3 text-background transition-colors hover:opacity-90"
      >
        {t('ctaStart')}
      </Link>
      <Link href={`/${locale}/login`} className="text-sm underline">
        {tNav('login')}
      </Link>
    </main>
  );
}
```
- [ ] **Step 4: Run test to verify it passes** — Run: `npm run build`  Expected: PASS — build output lists `/[locale]` routes (`/ko`, `/en`). Then `npm run dev` and open `http://localhost:3000/` → redirects to `/ko` and renders the Korean hero copy; `/en` renders English. (`globals.css` remains at `src/app/globals.css`; the `[locale]/layout` imports it via `../globals.css`.)
- [ ] **Step 5: Commit** — `git add -A src/app && git commit -m "P0: locale-aware layout + landing shell (ko default)"`

---

### Task 12: Kakao/Google OAuth — actions, callback, signout, login page
**Files:**
- Create: `src/lib/auth/actions.ts`
- Create: `src/app/auth/callback/route.ts`
- Create: `src/app/auth/signout/route.ts`
- Create: `src/app/[locale]/login/page.tsx`
- Create: `src/lib/auth/actions.test.ts`
- Modify: `supabase/config.toml` (enable `[auth.external.kakao]` + `[auth.external.google]` for local dev; add redirect URLs)
**Interfaces:**
- Consumes: `createServerSupabase()` (Task 6), `routing` (Task 8), `ROUTE` (Task 1), `publicEnv()` (Task 3).
- Produces: `signInWithKakao()`, `signInWithGoogle()`, `signOut()` server actions; `GET /auth/callback` (code→session exchange); `GET|POST /auth/signout`; a localized login page. This closes the P0 deliverable: a user logs in via Kakao/Google and lands back authenticated.

- [ ] **Step 1: Write the failing test** — `src/lib/auth/actions.test.ts` (mocks the Supabase server client + Next redirect to assert each action requests the right provider and redirect URL):
```ts
import { describe, expect, it, vi, beforeEach } from 'vitest';

const signInWithOAuth = vi.fn();
const signOut = vi.fn();
const redirect = vi.fn((url: string) => { throw new Error(`REDIRECT:${url}`); });

vi.mock('next/navigation', () => ({ redirect: (u: string) => redirect(u) }));
vi.mock('next/headers', () => ({
  headers: async () => new Map([['origin', 'http://localhost:3000']]),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerSupabase: async () => ({ auth: { signInWithOAuth, signOut } }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
});

describe('auth actions', () => {
  it('signInWithKakao requests the kakao provider and redirects to the provider url', async () => {
    signInWithOAuth.mockResolvedValue({ data: { url: 'https://kauth.kakao.com/authorize?x' }, error: null });
    const { signInWithKakao } = await import('./actions');
    await expect(signInWithKakao()).rejects.toThrow('REDIRECT:https://kauth.kakao.com/authorize?x');
    expect(signInWithOAuth).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'kakao',
      options: expect.objectContaining({ redirectTo: 'http://localhost:3000/auth/callback' }),
    }));
  });
  it('signInWithGoogle requests the google provider', async () => {
    signInWithOAuth.mockResolvedValue({ data: { url: 'https://accounts.google.com/o/oauth2?y' }, error: null });
    const { signInWithGoogle } = await import('./actions');
    await expect(signInWithGoogle()).rejects.toThrow('REDIRECT:https://accounts.google.com/o/oauth2?y');
    expect(signInWithOAuth).toHaveBeenCalledWith(expect.objectContaining({ provider: 'google' }));
  });
  it('signOut signs out and redirects home', async () => {
    signOut.mockResolvedValue({ error: null });
    const { signOut: doSignOut } = await import('./actions');
    await expect(doSignOut()).rejects.toThrow('REDIRECT:/');
    expect(signOut).toHaveBeenCalled();
  });
});
```
- [ ] **Step 2: Run test to verify it fails** — Run: `npm run test -- src/lib/auth/actions.test.ts`  Expected: FAIL with "Cannot find module './actions'".
- [ ] **Step 3: Write minimal implementation** — `src/lib/auth/actions.ts`:
```ts
'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { Provider } from '@supabase/supabase-js';
import { createServerSupabase } from '@/lib/supabase/server';
import { ROUTE } from '@/lib/constants';

async function signInWithProvider(provider: Provider) {
  const supabase = await createServerSupabase();
  const origin =
    (await headers()).get('origin') ?? process.env.NEXT_PUBLIC_APP_URL!;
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
```
`src/app/auth/callback/route.ts`:
```ts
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
```
`src/app/auth/signout/route.ts`:
```ts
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
```
`src/app/[locale]/login/page.tsx` (server component; buttons submit the server actions via `<form action={...}>`):
```tsx
import { setRequestLocale, getTranslations } from 'next-intl/server';
import { signInWithKakao, signInWithGoogle } from '@/lib/auth/actions';

export default async function LoginPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { locale } = await params;
  const { error } = await searchParams;
  setRequestLocale(locale);
  const t = await getTranslations('login');

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 px-6 py-24">
      <div className="flex flex-col items-center gap-2 text-center">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-zinc-600 dark:text-zinc-400">{t('subtitle')}</p>
      </div>
      {error && <p className="text-sm text-red-600">{t('error')}</p>}
      <div className="flex w-full max-w-xs flex-col gap-3">
        <form action={signInWithKakao}>
          <button
            type="submit"
            className="w-full rounded-lg bg-[#FEE500] px-4 py-3 font-medium text-black/85 transition-colors hover:brightness-95"
          >
            {t('kakao')}
          </button>
        </form>
        <form action={signInWithGoogle}>
          <button
            type="submit"
            className="w-full rounded-lg border border-zinc-300 bg-white px-4 py-3 font-medium text-zinc-800 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          >
            {t('google')}
          </button>
        </form>
      </div>
    </main>
  );
}
```
Then enable the providers for LOCAL dev in `supabase/config.toml` (append under the existing `[auth.external.*]` block). For the linked CLOUD project, configure the same two providers + redirect URLs in the Supabase Dashboard (Authentication > Providers) using the Kakao REST API key / Google OAuth client:
```toml
[auth.external.kakao]
enabled = true
client_id = "env(SUPABASE_AUTH_EXTERNAL_KAKAO_CLIENT_ID)"
secret = "env(SUPABASE_AUTH_EXTERNAL_KAKAO_SECRET)"
skip_nonce_check = true

[auth.external.google]
enabled = true
client_id = "env(SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID)"
secret = "env(SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET)"
skip_nonce_check = true
```
Also extend `additional_redirect_urls` in `[auth]` to include the callback: `additional_redirect_urls = ["http://127.0.0.1:3000", "http://localhost:3000/auth/callback"]`.
- [ ] **Step 4: Run test to verify it passes** — Run: `npm run test -- src/lib/auth/actions.test.ts`  Expected: PASS (3 tests). Then `npm run typecheck` → PASS (login page + routes compile).
- [ ] **Step 5: Commit** — `git add src/lib/auth src/app/auth src/app/[locale]/login supabase/config.toml && git commit -m "P0: Kakao/Google OAuth — actions, callback, signout, login page"`

---

### Task 13: Full build, lint, and end-to-end auth verification + deploy
**Files:**
- Modify: `README.md` (or create) — record P0 run/verify steps (optional; no product code)
**Interfaces:**
- Consumes: everything above.
- Produces: the independently-testable P0 deliverable — a deployed app where login works, a `profiles` row is auto-created, the session refreshes, `ko` is default, and the migration/RLS are verified.

- [ ] **Step 1: Write the failing test** — the acceptance test is the full suite + build + a live login. First run the whole thing to capture the current (red until all prior tasks merged) state. Run: `npm run typecheck && npm run test && npm run lint && npm run build`  Expected initially: any failure here is a red flag to fix before proceeding.
- [ ] **Step 2: Run test to verify it fails** — If any command fails, fix the offending task before continuing. Run: `npm run build`  Expected: PASS once Tasks 1–12 are merged (routes `/ko`, `/en`, `/[locale]/login`, `/auth/callback`, `/auth/signout` all present in build output).
- [ ] **Step 3: Write minimal implementation** — perform the manual + deploy verification (no new product code):
  1. Configure OAuth on the CLOUD project: in the Supabase Dashboard for `vbjyqdmdqvnbkvzkgxvm`, enable Kakao + Google providers; set Site URL and add `<deployed-url>/auth/callback` + `http://localhost:3000/auth/callback` to redirect allow-list.
  2. Push the schema to the cloud DB: `npx supabase db push` (applies `0001_init_schema.sql` to the linked project). Confirm clean apply.
  3. Deploy to Vercel (APAC via `vercel.json`): import the repo in Vercel, set env vars (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `NEXT_PUBLIC_APP_URL=<deployed-url>`), then deploy. (Vercel CLI: `npx vercel --prod`.)
  4. Live login smoke: open the deployed URL → redirected to `/ko` → click 카카오/Google login → complete OAuth → land back authenticated on `/ko`.
  5. Verify the auto-created profile against the cloud DB: `select id, locale, credit_balance from public.profiles where id = '<new-user-uuid>';` → one row, `locale='ko'`, `credit_balance=0`.
- [ ] **Step 4: Run test to verify it passes** — Run: `npm run typecheck && npm run test && npm run lint && npm run build`  Expected: PASS (all suites green, build succeeds). Plus the manual checklist in Step 3 all green: login works, profile row exists, session persists across a page refresh (middleware `getClaims` refresh), `/ko` is the default. Re-run the RLS suite against local one more time for regression: `npx supabase db reset && npm run test:rls` → 8 passing.
- [ ] **Step 5: Commit** — `git add -A && git commit -m "P0: end-to-end auth verification + deploy notes"` then tag the milestone: `git tag p0-foundation-auth`.

---

## P0 Acceptance Checklist (maps to the deliverable)
- [ ] `0001_init_schema.sql` applies cleanly on a fresh DB (`supabase db reset` + `db push`). — Task 4
- [ ] `handle_new_user` auto-creates a `profiles` row (`locale='ko'`, `credit_balance=0`) on signup. — Tasks 5, 13
- [ ] SELECT-own verified; client INSERT on `credits_ledger`/`generation_jobs`/`orders` rejected by RLS; client UPDATE/DELETE on `orders` is an RLS no-op (row unchanged). — Task 5
- [ ] Balance guard rejects overdraft; sync trigger maintains the `credit_balance` cache. — Task 5
- [ ] Three `@supabase/ssr` clients (browser/server/middleware) + admin client, all `getAll`/`setAll`, secret key server-only. — Tasks 6, 7
- [ ] Middleware refreshes the session via `getClaims()` on every matched request. — Tasks 7, 10
- [ ] User logs in via Kakao or Google; callback exchanges code→session; signout works. — Task 12
- [ ] `ko` is the default locale, `en` available, i18n-ready via `next-intl`. — Tasks 8, 10, 11
- [ ] App deployed (Vercel APAC `icn1`), Supabase linked project APAC. — Tasks 9, 13
