# P3 — Payments (PayApp) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a PayApp adapter behind the canonical `PaymentProvider` interface so a user can buy a credit pack — server creates a pending order + PayApp `payurl` (`var1=order_id`), the feedback webhook verifies + idempotently grants credits (unique on `mul_no`), marks the order paid and responds body `SUCCESS`, and a refund posts a compensating ledger row via `cmd=paycancel`.

**Architecture:** `src/lib/payments/payapp.ts` implements `PaymentProvider` (`createCheckout` → `cmd=payrequest`, `verifyFeedback` → parse+verify form POST, `refund` → `cmd=paycancel`) against `https://api.payapp.kr/oapi/apiLoad.html`; a factory (`src/lib/payments/index.ts`) injects server-only PayApp secrets from `env`. `src/lib/orders.ts` (secret-key admin client) creates/updates `orders`; the checkout server action (`src/app/actions/checkout.ts`) creates a pending order then a PayApp checkout; the feedback route (`src/app/api/payapp/webhook/route.ts`) verifies + calls the P2 `grantPurchase` (idempotent on `provider_payment_id` = `mul_no`) and always answers HTTP 200 `SUCCESS`. Refund (`orders.refundOrder`) calls `paycancel` then claws back credits with a `reason='refund'` ledger row.

**Tech Stack:** Next.js 16.2.x App Router (Node runtime route handlers + server actions), React 19.2.x (client `BuyButton`), TypeScript 5, zod v4, `@supabase/ssr` / `@supabase/supabase-js` (server + admin clients), next-intl (billing strings), **vitest** for unit tests (introduced by this milestone). PayApp has no official SDK — form-POST REST + feedback webhook.

## Global Constraints

- **Framework floors:** Next.js **16.2.x** (App Router, Turbopack, Node runtime for server code). React 19.2.x. Tailwind v4. zod v4. TypeScript 5.
- **AI SDK:** if the Vercel AI SDK is used it MUST be **v7** (`ai@7` + `@ai-sdk/gateway`); fallbacks `@ai-sdk/openai`, `@google/genai`. Primary generation path uses the **OpenAI SDK `images.edit`** directly. (Not touched by P3.)
- **Supabase auth model:** asymmetric JWT + new key format `sb_publishable_*` (client) / `sb_secret_*` (server). **Secret keys are server-only — never `NEXT_PUBLIC_`.** Use `getClaims()`/`getUser()`, never trust `getSession()` for authz.
- **@supabase/ssr cookies:** always use the `getAll`/`setAll` cookie interface (never `get`/`set`/`remove`). Three clients: browser, server, middleware.
- **Money integrity:** ALL credit/job/order writes happen **server-side with the secret key**. RLS grants **SELECT own only**; clients have **no INSERT/UPDATE/DELETE** on `credits_ledger`, `generation_jobs`, `orders`, `profiles`. Balance truth = `credits_ledger` (append-only); `profiles.credit_balance` is a trigger-maintained cache.
- **No inline generation.** Generation is always queue + async worker. `after()`/`waitUntil` are forbidden. Dispatch = atomic (ledger debit + job insert) then queue publish with idempotency key = `job_id`. (Not touched by P3.)
- **`gpt-image-2` has NO `input_fidelity` param** (M0: returns 400). Do not send it.
- **Latency reality:** `gpt-image-2` edit is ~75–172s/image; batches parallel fan-out, previews `quality:'low'`, stream as they finish; worker `maxDuration` 300s. (Not touched by P3.)
- **PayApp webhook:** must respond **HTTP 200 with body `SUCCESS`** (no 302 redirect, or delivery fails). Grant is idempotent on `mul_no` (`orders.provider_payment_id` / `credits_ledger.provider_payment_id` UNIQUE). Payment secrets (`PAYAPP_USERID/LINKKEY/LINKVAL`) are server env only. **Never grant credits from `returnurl`** — only from the authenticated feedback webhook.
- **i18n:** `ko` is the default locale, `en` available, i18n-ready structure (next-intl). Korea-first copy.
- **Privacy (PIPA):** uploaded faces = sensitive biometric data — explicit consent, age gate, retention limit, cross-border transfer consent. AI-generated disclosure on outputs; Gemini SynthID non-removable. (Not touched by P3.)
- **Regions:** pin Supabase + Vercel to APAC.

---

## Dependencies consumed from P0 / P2 (do NOT redefine — import)

These are canonical and produced by earlier milestones. This plan imports them; tests mock them.

- **`src/lib/types.ts` (P0):** `PaymentProvider`, `PaymentProviderId`, `CheckoutRequest`, `CheckoutResult`, `FeedbackResult`, `RefundResult`, `Order`, `OrderStatus`. (Exact shapes in the Architecture Contract §4.)
- **`src/lib/constants.ts` (P0):** `PAYAPP` (`API_URL`, `CMD_PAYREQUEST`, `CMD_PAYCANCEL`, `FEEDBACK_OK_BODY`, `MIN_PRICE_KRW`), `ROUTE.PAYAPP_WEBHOOK`, `LEDGER_REASON`.
- **`src/lib/env.ts` (P0):** typed `env` accessor exposing (at minimum) `PAYAPP_USERID`, `PAYAPP_LINKKEY`, `PAYAPP_LINKVAL`, `NEXT_PUBLIC_APP_URL`. If P0 shipped `env.ts` without the PayApp keys, add them to its zod schema (see Task 6). Assumed signature: `export const env: { PAYAPP_USERID: string; PAYAPP_LINKKEY: string; PAYAPP_LINKVAL: string; NEXT_PUBLIC_APP_URL: string; /* …other keys… */ }`.
- **`src/lib/supabase/admin.ts` (P0):** `export function createAdminClient(): SupabaseClient` — supabase-js client built with `SUPABASE_SECRET_KEY` (bypasses RLS). Used for all `orders` / `credits_ledger` / `profiles` writes here.
- **`src/lib/supabase/server.ts` (P0):** `export function createClient(): Promise<SupabaseClient>` — RSC/action server client (`getAll`/`setAll` cookies); `supabase.auth.getClaims()` returns `{ data: { claims: { sub: string } } | null, error }`.
- **`src/lib/credits.ts` (P2):** `grantPurchase(input: { userId: string; amount: number; orderId: string; providerPaymentId: string }): Promise<{ granted: boolean }>` — idempotent purchase grant (unique on `providerPaymentId`, returns `granted:false` on retry). (P3 calls this from the webhook.)
- **next-intl (P0):** `getTranslations` (server) for billing strings; `messages/ko.json` + `messages/en.json` exist.

**PayApp `pay_state` reference** (feedback webhook `pay_state` field): `1`=결제요청(requested), `4`=결제완료(complete → grant), `8`=부분취소, `9`=결제취소(refunded). We grant **only** on `4`.

**PayApp response format:** both `payrequest` and `paycancel` return a `application/x-www-form-urlencoded` body, e.g. `state=1&errorMessage=&mul_no=12345&payurl=https%3A%2F%2F...`. `state=1` = success. Parse with `URLSearchParams`.

---

### Task 1: Test harness + payment DTOs (`src/lib/payments/types.ts`)

**Files:**
- Create: `vitest.config.ts`
- Create: `src/lib/payments/types.ts`
- Create: `tests/lib/payments/types.test.ts`
- Modify: `package.json` (add `vitest` devDep + `test`/`test:watch` scripts)

**Interfaces:**
- Consumes: `PaymentProvider`, `CheckoutRequest`, `CheckoutResult`, `FeedbackResult`, `RefundResult`, `PaymentProviderId` from `@/lib/types`; `PAYAPP` from `@/lib/constants`.
- Produces: re-exported payment types; `PAY_STATE` const; `CreditPack` type; `CREDIT_PACKS` array; `getCreditPack(id)`; `formatKrw(amountMinor)`.

- [ ] **Step 1: Write the failing test** — create `tests/lib/payments/types.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { CREDIT_PACKS, getCreditPack, PAY_STATE, formatKrw } from '@/lib/payments/types';
import { PAYAPP } from '@/lib/constants';

describe('payments/types', () => {
  it('every credit pack meets the PayApp minimum price and grants credits', () => {
    expect(CREDIT_PACKS.length).toBeGreaterThan(0);
    for (const pack of CREDIT_PACKS) {
      expect(pack.amountMinor).toBeGreaterThanOrEqual(PAYAPP.MIN_PRICE_KRW);
      expect(pack.credits).toBeGreaterThan(0);
    }
  });

  it('getCreditPack resolves a known pack and returns undefined for unknown', () => {
    expect(getCreditPack('pack_basic')?.credits).toBe(8);
    expect(getCreditPack('does-not-exist')).toBeUndefined();
  });

  it('PAY_STATE.COMPLETE is "4" (the only value we grant on)', () => {
    expect(PAY_STATE.COMPLETE).toBe('4');
  });

  it('formatKrw renders won with ko-KR thousands separators', () => {
    expect(formatKrw(12900)).toBe('₩12,900');
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npm i -D vitest && npx vitest run tests/lib/payments/types.test.ts`  Expected: FAIL — "Cannot find module '@/lib/payments/types'" (and no `vitest.config.ts` alias yet).

- [ ] **Step 3: Write minimal implementation** — create `vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
```
Add to `package.json` `"scripts"`: `"test": "vitest run"`, `"test:watch": "vitest"` (and `vitest` under `devDependencies` — installed in Step 2). Then create `src/lib/payments/types.ts`:
```ts
// src/lib/payments/types.ts — PaymentProvider interface re-export + payment DTOs (P3).
export type {
  PaymentProvider,
  PaymentProviderId,
  CheckoutRequest,
  CheckoutResult,
  FeedbackResult,
  RefundResult,
} from '@/lib/types';

// PayApp feedback `pay_state` values. We grant credits ONLY on COMPLETE.
export const PAY_STATE = {
  REQUESTED: '1',       // 결제요청
  COMPLETE: '4',        // 결제완료 → grant
  PARTIAL_CANCEL: '8',  // 부분취소
  CANCELLED: '9',       // 결제취소
} as const;

// A purchasable credit pack. amountMinor = KRW won (integer), >= PAYAPP.MIN_PRICE_KRW.
export interface CreditPack {
  id: string;
  nameKo: string;
  nameEn: string;
  amountMinor: number;
  credits: number;
}

export const CREDIT_PACKS: readonly CreditPack[] = [
  { id: 'pack_starter', nameKo: '스타터 팩', nameEn: 'Starter', amountMinor: 3300, credits: 3 },
  { id: 'pack_basic', nameKo: '베이직 팩', nameEn: 'Basic', amountMinor: 6600, credits: 8 },
  { id: 'pack_pro', nameKo: '프로 팩', nameEn: 'Pro', amountMinor: 12900, credits: 18 },
] as const;

export function getCreditPack(id: string): CreditPack | undefined {
  return CREDIT_PACKS.find((pack) => pack.id === id);
}

// KRW display formatter for the billing UI.
export function formatKrw(amountMinor: number): string {
  return `₩${amountMinor.toLocaleString('ko-KR')}`;
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/lib/payments/types.test.ts`  Expected: PASS (4 tests).

- [ ] **Step 5: Commit** — `git add vitest.config.ts package.json package-lock.json src/lib/payments/types.ts tests/lib/payments/types.test.ts && git commit -m "P3: vitest harness + payment DTOs (credit packs, PAY_STATE)"`

---

### Task 2: Orders service — create & status updates (`src/lib/orders.ts`)

**Files:**
- Create: `src/lib/orders.ts`
- Create: `tests/lib/orders.test.ts`

**Interfaces:**
- Consumes: `createAdminClient()` from `@/lib/supabase/admin`; `Order`, `PaymentProviderId` from `@/lib/types`. (`LEDGER_REASON` / `getPaymentProvider` are pulled in later by Task 7's `refundOrder`, not here — keep this file's imports to what Task 2's code uses so `noUnusedLocals` stays green.)
- Produces: `createPendingOrder(input) → { orderId }`, `attachProviderPaymentId(orderId, providerPaymentId) → void`, `getOrderById(orderId) → Order | null`, `markOrderPaid(orderId, rawPayload) → void`, `markOrderRefunded(orderId) → void`. (Consumed by Tasks 8, 9 and refund Task 7.)

> **Note on the NOT-NULL `provider_payment_id`:** `orders.provider_payment_id` is NOT NULL, but the PayApp `mul_no` is unknown until `payrequest` returns — and `var1` must carry our order id *before* that call. So `createPendingOrder` seeds `provider_payment_id` with the freshly generated order id (unique), and `attachProviderPaymentId` overwrites it with the real `mul_no` after checkout.

- [ ] **Step 1: Write the failing test** — create `tests/lib/orders.test.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mutable per-table SELECT result + a call log the mock records into.
const tableResults: Record<string, unknown> = {};
const calls: Array<[string, string, unknown]> = []; // [op, table, payload]

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      insert: (row: unknown) => {
        calls.push(['insert', table, row]);
        return { error: null };
      },
      update: (row: unknown) => ({
        eq: (_col: string, _val: string) => {
          calls.push(['update', table, row]);
          return { error: null };
        },
      }),
      select: (_cols?: string) => ({
        eq: (_col: string, _val: string) => ({
          maybeSingle: () => ({ data: tableResults[table] ?? null, error: null }),
          single: () => ({ data: tableResults[table] ?? null, error: null }),
        }),
      }),
    }),
  }),
}));

import {
  createPendingOrder,
  attachProviderPaymentId,
  getOrderById,
  markOrderPaid,
  markOrderRefunded,
} from '@/lib/orders';

beforeEach(() => {
  calls.length = 0;
  for (const k of Object.keys(tableResults)) delete tableResults[k];
});

describe('orders service', () => {
  it('createPendingOrder inserts a pending order seeded with its own id as provider_payment_id', async () => {
    const { orderId } = await createPendingOrder({
      userId: 'user-1',
      provider: 'payapp',
      amountMinor: 6600,
      creditsGranted: 8,
    });
    expect(orderId).toMatch(/[0-9a-f-]{36}/);
    const [op, table, row] = calls[0];
    expect(op).toBe('insert');
    expect(table).toBe('orders');
    const r = row as Record<string, unknown>;
    expect(r.id).toBe(orderId);
    expect(r.provider_payment_id).toBe(orderId); // seeded placeholder
    expect(r.status).toBe('pending');
    expect(r.provider).toBe('payapp');
    expect(r.amount_minor).toBe(6600);
    expect(r.credits_granted).toBe(8);
  });

  it('attachProviderPaymentId updates the order with the real mul_no', async () => {
    await attachProviderPaymentId('order-1', 'mul-999');
    const [op, table, row] = calls[0];
    expect(op).toBe('update');
    expect(table).toBe('orders');
    expect((row as Record<string, unknown>).provider_payment_id).toBe('mul-999');
  });

  it('getOrderById maps a DB row to the camelCase Order shape', async () => {
    tableResults.orders = {
      id: 'order-1', user_id: 'user-1', provider: 'payapp', provider_payment_id: 'mul-999',
      amount_minor: 6600, currency: 'KRW', credits_granted: 8, status: 'pending',
      raw_payload: null, created_at: '2026-07-03T00:00:00Z',
    };
    const order = await getOrderById('order-1');
    expect(order).toMatchObject({
      id: 'order-1', userId: 'user-1', provider: 'payapp', providerPaymentId: 'mul-999',
      amountMinor: 6600, creditsGranted: 8, status: 'pending',
    });
  });

  it('getOrderById returns null when the order is missing', async () => {
    expect(await getOrderById('nope')).toBeNull();
  });

  it('markOrderPaid / markOrderRefunded set the status', async () => {
    await markOrderPaid('order-1', { pay_state: '4' });
    expect((calls[0][2] as Record<string, unknown>).status).toBe('paid');
    calls.length = 0;
    await markOrderRefunded('order-1');
    expect((calls[0][2] as Record<string, unknown>).status).toBe('refunded');
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/lib/orders.test.ts`  Expected: FAIL — "Cannot find module '@/lib/orders'".

- [ ] **Step 3: Write minimal implementation** — create `src/lib/orders.ts`:
```ts
// src/lib/orders.ts — Order create/update service. Server-only, sb_secret_ key (RLS bypass).
import { randomUUID } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/admin';
import type { Order, PaymentProviderId } from '@/lib/types';

export async function createPendingOrder(input: {
  userId: string;
  provider: PaymentProviderId;
  amountMinor: number;
  creditsGranted: number;
}): Promise<{ orderId: string }> {
  const orderId = randomUUID();
  const supabase = createAdminClient();
  const { error } = await supabase.from('orders').insert({
    id: orderId,
    user_id: input.userId,
    provider: input.provider,
    // provider_payment_id is NOT NULL and unknown until payrequest returns mul_no;
    // seed with the order id (unique), overwrite via attachProviderPaymentId.
    provider_payment_id: orderId,
    amount_minor: input.amountMinor,
    credits_granted: input.creditsGranted,
    status: 'pending',
  });
  if (error) throw new Error(`createPendingOrder failed: ${error.message}`);
  return { orderId };
}

export async function attachProviderPaymentId(
  orderId: string,
  providerPaymentId: string,
): Promise<void> {
  const supabase = createAdminClient();
  const { error } = await supabase
    .from('orders')
    .update({ provider_payment_id: providerPaymentId, updated_at: new Date().toISOString() })
    .eq('id', orderId);
  if (error) throw new Error(`attachProviderPaymentId failed: ${error.message}`);
}

export async function getOrderById(orderId: string): Promise<Order | null> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from('orders')
    .select('*')
    .eq('id', orderId)
    .maybeSingle();
  if (error) throw new Error(`getOrderById failed: ${error.message}`);
  if (!data) return null;
  const row = data as Record<string, unknown>;
  return {
    id: row.id as string,
    userId: row.user_id as string,
    provider: row.provider as PaymentProviderId,
    providerPaymentId: row.provider_payment_id as string,
    amountMinor: row.amount_minor as number,
    currency: row.currency as string,
    creditsGranted: row.credits_granted as number,
    status: row.status as Order['status'],
    rawPayload: row.raw_payload,
    createdAt: row.created_at as string,
  };
}

export async function markOrderPaid(orderId: string, rawPayload: unknown): Promise<void> {
  const supabase = createAdminClient();
  const { error } = await supabase
    .from('orders')
    .update({ status: 'paid', raw_payload: rawPayload, updated_at: new Date().toISOString() })
    .eq('id', orderId);
  if (error) throw new Error(`markOrderPaid failed: ${error.message}`);
}

export async function markOrderRefunded(orderId: string): Promise<void> {
  const supabase = createAdminClient();
  const { error } = await supabase
    .from('orders')
    .update({ status: 'refunded', updated_at: new Date().toISOString() })
    .eq('id', orderId);
  if (error) throw new Error(`markOrderRefunded failed: ${error.message}`);
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/lib/orders.test.ts`  Expected: PASS (5 tests).

- [ ] **Step 5: Commit** — `git add src/lib/orders.ts tests/lib/orders.test.ts && git commit -m "P3: orders service (create pending, attach mul_no, paid/refunded, getById)"`

---

### Task 3: PayApp adapter — `createCheckout` (`src/lib/payments/payapp.ts`)

**Files:**
- Create: `src/lib/payments/payapp.ts`
- Create: `tests/lib/payments/payapp.createCheckout.test.ts`

**Interfaces:**
- Consumes: `PaymentProvider`, `CheckoutRequest`, `CheckoutResult`, `FeedbackResult`, `RefundResult`, `PAY_STATE` from `@/lib/payments/types`; `PAYAPP`, `ROUTE` from `@/lib/constants`; global `fetch`.
- Produces: `interface PayAppConfig`; `class PayAppProvider implements PaymentProvider` with `id='payapp'` and `createCheckout` (this task; `verifyFeedback`/`refund` added in Tasks 4–5).

- [ ] **Step 1: Write the failing test** — create `tests/lib/payments/payapp.createCheckout.test.ts`:
```ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { PayAppProvider } from '@/lib/payments/payapp';
import { PAYAPP } from '@/lib/constants';

const cfg = { userid: 'merchant1', linkkey: 'LK', linkval: 'LV', appUrl: 'https://app.example.com' };

afterEach(() => vi.unstubAllGlobals());

function stubFetch(responseBody: string) {
  const fetchMock = vi.fn(async () => new Response(responseBody, { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('PayAppProvider.createCheckout', () => {
  it('posts cmd=payrequest with var1=orderId and returns payUrl + mul_no', async () => {
    const fetchMock = stubFetch('state=1&errorMessage=&mul_no=778899&payurl=https%3A%2F%2Fpayapp.kr%2Fpay%2Fabc');
    const provider = new PayAppProvider(cfg);

    const result = await provider.createCheckout({
      userId: 'user-1', orderId: 'order-1', goodName: '베이직 팩', amountMinor: 6600, creditsGranted: 8,
    });

    expect(result).toEqual({ payUrl: 'https://payapp.kr/pay/abc', providerPaymentId: '778899' });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(PAYAPP.API_URL);
    const sent = new URLSearchParams((init as RequestInit).body as string);
    expect(sent.get('cmd')).toBe(PAYAPP.CMD_PAYREQUEST);
    expect(sent.get('userid')).toBe('merchant1');
    expect(sent.get('linkkey')).toBe('LK');
    expect(sent.get('price')).toBe('6600');
    expect(sent.get('var1')).toBe('order-1'); // our order id echoed back in feedback
    expect(sent.get('feedbackurl')).toBe('https://app.example.com/api/payapp/webhook');
    expect(sent.get('smsuse')).toBe('n');
  });

  it('rejects amounts below the PayApp minimum', async () => {
    stubFetch('state=1&mul_no=1&payurl=x');
    const provider = new PayAppProvider(cfg);
    await expect(
      provider.createCheckout({ userId: 'u', orderId: 'o', goodName: 'g', amountMinor: 500, creditsGranted: 1 }),
    ).rejects.toThrow(/minimum/);
  });

  it('throws when PayApp responds state != 1', async () => {
    stubFetch('state=0&errorMessage=invalid+merchant');
    const provider = new PayAppProvider(cfg);
    await expect(
      provider.createCheckout({ userId: 'u', orderId: 'o', goodName: 'g', amountMinor: 6600, creditsGranted: 8 }),
    ).rejects.toThrow(/payrequest failed/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/lib/payments/payapp.createCheckout.test.ts`  Expected: FAIL — "Cannot find module '@/lib/payments/payapp'".

- [ ] **Step 3: Write minimal implementation** — create `src/lib/payments/payapp.ts`:
```ts
// src/lib/payments/payapp.ts — PayApp adapter implementing PaymentProvider (P3).
import type {
  PaymentProvider,
  CheckoutRequest,
  CheckoutResult,
  FeedbackResult,
  RefundResult,
} from '@/lib/payments/types';
import { PAYAPP, ROUTE } from '@/lib/constants';

export interface PayAppConfig {
  userid: string;   // PAYAPP_USERID
  linkkey: string;  // PAYAPP_LINKKEY (API auth)
  linkval: string;  // PAYAPP_LINKVAL (feedback verification)
  appUrl: string;   // NEXT_PUBLIC_APP_URL (feedbackurl / returnurl base)
}

export class PayAppProvider implements PaymentProvider {
  readonly id = 'payapp' as const;

  constructor(private readonly cfg: PayAppConfig) {}

  async createCheckout(req: CheckoutRequest): Promise<CheckoutResult> {
    if (req.amountMinor < PAYAPP.MIN_PRICE_KRW) {
      throw new Error(
        `createCheckout: amount ${req.amountMinor} below PayApp minimum ${PAYAPP.MIN_PRICE_KRW}`,
      );
    }
    const body = new URLSearchParams({
      cmd: PAYAPP.CMD_PAYREQUEST,
      userid: this.cfg.userid,
      linkkey: this.cfg.linkkey,
      goodname: req.goodName,
      price: String(req.amountMinor),
      var1: req.orderId,   // our order id — echoed back in the feedback webhook
      var2: req.userId,
      feedbackurl: `${this.cfg.appUrl}${ROUTE.PAYAPP_WEBHOOK}`,
      returnurl: `${this.cfg.appUrl}/ko/billing`,
      smsuse: 'n',         // no SMS; we redirect the browser to payurl ourselves
      reqaddr: '0',
    });
    const res = await fetch(PAYAPP.API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const parsed = new URLSearchParams(await res.text());
    if (parsed.get('state') !== '1') {
      throw new Error(`payrequest failed: ${parsed.get('errorMessage') ?? 'unknown error'}`);
    }
    const payUrl = parsed.get('payurl');
    const mulNo = parsed.get('mul_no');
    if (!payUrl || !mulNo) {
      throw new Error('payrequest response missing payurl/mul_no');
    }
    return { payUrl, providerPaymentId: mulNo };
  }

  // verifyFeedback — implemented in Task 4.
  async verifyFeedback(_rawForm: Record<string, string>): Promise<FeedbackResult> {
    throw new Error('not implemented');
  }

  // refund — implemented in Task 5.
  async refund(_providerPaymentId: string, _amountMinor: number): Promise<RefundResult> {
    throw new Error('not implemented');
  }
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/lib/payments/payapp.createCheckout.test.ts`  Expected: PASS (3 tests).

- [ ] **Step 5: Commit** — `git add src/lib/payments/payapp.ts tests/lib/payments/payapp.createCheckout.test.ts && git commit -m "P3: PayApp adapter createCheckout (payrequest -> payurl + mul_no)"`

---

### Task 4: PayApp adapter — `verifyFeedback`

**Files:**
- Modify: `src/lib/payments/payapp.ts` (replace the `verifyFeedback` stub)
- Create: `tests/lib/payments/payapp.verifyFeedback.test.ts`

**Interfaces:**
- Consumes: `PAY_STATE` from `@/lib/payments/types`; adapter `cfg`.
- Produces: `verifyFeedback(rawForm) → FeedbackResult` (`ok` = signature+complete+ids present; `status` = `'paid'` iff `pay_state === '4'`; `amountMinor` from `price` for the caller's price check).

> **Verification rule (userid + linkkey + linkval, per Architecture Contract §2/§8).** The two PayApp secrets guard the integration in *opposite directions*: **`linkkey`** authenticates our **outbound** API calls — Tasks 3 & 5 send it in the `payrequest`/`paycancel` body, so PayApp only accepts requests from us. **`linkval`** is the value PayApp echoes back in the **inbound** feedback POST to prove the callback is genuine. PayApp does **not** transmit `linkkey` in the feedback body, so the feedback signature is `userid === cfg.userid && linkval === cfg.linkval`. **Do NOT add a `rawForm.linkkey === cfg.linkkey` check to `verifyFeedback`:** `linkkey` is absent from the feedback payload, so that comparison evaluates to `'' === cfg.linkkey`, permanently forcing `ok=false` and silently blocking *every* credit grant. `amountMinor` (from `price`) is returned so the webhook can compare it against the stored order (price-tamper defense lives in the webhook, Task 9).

- [ ] **Step 1: Write the failing test** — create `tests/lib/payments/payapp.verifyFeedback.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { PayAppProvider } from '@/lib/payments/payapp';

const cfg = { userid: 'merchant1', linkkey: 'LK', linkval: 'LV', appUrl: 'https://app.example.com' };
const provider = new PayAppProvider(cfg);

function form(overrides: Record<string, string> = {}) {
  return {
    userid: 'merchant1', linkval: 'LV', var1: 'order-1', mul_no: '778899',
    price: '6600', pay_state: '4', goodname: '베이직 팩', ...overrides,
  };
}

describe('PayAppProvider.verifyFeedback', () => {
  it('accepts a verified, completed payment', async () => {
    const r = await provider.verifyFeedback(form());
    expect(r).toEqual({
      ok: true, orderId: 'order-1', providerPaymentId: '778899', amountMinor: 6600, status: 'paid',
    });
  });

  it('rejects a wrong linkval (signature mismatch) and never reports paid', async () => {
    const r = await provider.verifyFeedback(form({ linkval: 'WRONG' }));
    expect(r.ok).toBe(false);
  });

  it('rejects a wrong userid', async () => {
    const r = await provider.verifyFeedback(form({ userid: 'attacker' }));
    expect(r.ok).toBe(false);
  });

  it('treats a non-complete pay_state as ok=false / status=failed', async () => {
    const r = await provider.verifyFeedback(form({ pay_state: '1' })); // still just requested
    expect(r.ok).toBe(false);
    expect(r.status).toBe('failed');
  });

  it('surfaces the reported price for the webhook price check', async () => {
    const r = await provider.verifyFeedback(form({ price: '9999' }));
    expect(r.amountMinor).toBe(9999);
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/lib/payments/payapp.verifyFeedback.test.ts`  Expected: FAIL — throws "not implemented".

- [ ] **Step 3: Write minimal implementation** — in `src/lib/payments/payapp.ts`, add `import { PAY_STATE } from '@/lib/payments/types';` to the top imports, and replace the `verifyFeedback` stub with:
```ts
  async verifyFeedback(rawForm: Record<string, string>): Promise<FeedbackResult> {
    const userid = rawForm.userid ?? '';
    const linkval = rawForm.linkval ?? '';
    const orderId = rawForm.var1 ?? '';
    const providerPaymentId = rawForm.mul_no ?? '';
    const amountMinor = Number.parseInt(rawForm.price ?? '0', 10);
    const payState = rawForm.pay_state ?? '';

    const signatureOk = userid === this.cfg.userid && linkval === this.cfg.linkval;
    const completed = payState === PAY_STATE.COMPLETE;
    const ok = signatureOk && completed && orderId.length > 0 && providerPaymentId.length > 0;

    return {
      ok,
      orderId,
      providerPaymentId,
      amountMinor: Number.isNaN(amountMinor) ? 0 : amountMinor,
      status: completed ? 'paid' : 'failed',
    };
  }
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/lib/payments/payapp.verifyFeedback.test.ts`  Expected: PASS (5 tests).

- [ ] **Step 5: Commit** — `git add src/lib/payments/payapp.ts tests/lib/payments/payapp.verifyFeedback.test.ts && git commit -m "P3: PayApp adapter verifyFeedback (userid+linkval + pay_state complete)"`

---

### Task 5: PayApp adapter — `refund` (`cmd=paycancel`)

**Files:**
- Modify: `src/lib/payments/payapp.ts` (replace the `refund` stub)
- Create: `tests/lib/payments/payapp.refund.test.ts`

**Interfaces:**
- Consumes: `PAYAPP` from `@/lib/constants`; global `fetch`; adapter `cfg`.
- Produces: `refund(providerPaymentId, amountMinor) → RefundResult` (`ok` iff PayApp `state=1`; `refundedMinor = amountMinor` on success else 0).

- [ ] **Step 1: Write the failing test** — create `tests/lib/payments/payapp.refund.test.ts`:
```ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { PayAppProvider } from '@/lib/payments/payapp';
import { PAYAPP } from '@/lib/constants';

const cfg = { userid: 'merchant1', linkkey: 'LK', linkval: 'LV', appUrl: 'https://app.example.com' };

afterEach(() => vi.unstubAllGlobals());

describe('PayAppProvider.refund', () => {
  it('posts cmd=paycancel with mul_no and returns ok + refundedMinor on state=1', async () => {
    const fetchMock = vi.fn(async () => new Response('state=1&errorMessage=', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const r = await new PayAppProvider(cfg).refund('778899', 6600);
    expect(r).toEqual({ ok: true, refundedMinor: 6600 });

    const sent = new URLSearchParams((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(sent.get('cmd')).toBe(PAYAPP.CMD_PAYCANCEL);
    expect(sent.get('mul_no')).toBe('778899');
    expect(sent.get('userid')).toBe('merchant1');
    expect(sent.get('linkkey')).toBe('LK');
  });

  it('reports ok=false and 0 refunded when PayApp rejects the cancel', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('state=0&errorMessage=already+cancelled')));
    const r = await new PayAppProvider(cfg).refund('778899', 6600);
    expect(r).toEqual({ ok: false, refundedMinor: 0 });
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/lib/payments/payapp.refund.test.ts`  Expected: FAIL — throws "not implemented".

- [ ] **Step 3: Write minimal implementation** — in `src/lib/payments/payapp.ts`, replace the `refund` stub with:
```ts
  async refund(providerPaymentId: string, amountMinor: number): Promise<RefundResult> {
    const body = new URLSearchParams({
      cmd: PAYAPP.CMD_PAYCANCEL,
      userid: this.cfg.userid,
      linkkey: this.cfg.linkkey,
      mul_no: providerPaymentId,
      cancelmemo: 'refund',
    });
    const res = await fetch(PAYAPP.API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const ok = new URLSearchParams(await res.text()).get('state') === '1';
    return { ok, refundedMinor: ok ? amountMinor : 0 };
  }
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/lib/payments/payapp.refund.test.ts`  Expected: PASS (2 tests).

- [ ] **Step 5: Commit** — `git add src/lib/payments/payapp.ts tests/lib/payments/payapp.refund.test.ts && git commit -m "P3: PayApp adapter refund (paycancel)"`

---

### Task 6: Provider factory (`src/lib/payments/index.ts`) + env wiring

**Files:**
- Create: `src/lib/payments/index.ts`
- Create: `tests/lib/payments/index.test.ts`
- Modify: `src/lib/env.ts` (add PayApp keys to the zod schema if P0 omitted them — see note)
- Modify: `.env.local` (add `PAYAPP_USERID`, `PAYAPP_LINKKEY`, `PAYAPP_LINKVAL`, `NEXT_PUBLIC_APP_URL`)

**Interfaces:**
- Consumes: `env` from `@/lib/env`; `PayAppProvider` from `@/lib/payments/payapp`; `PaymentProvider`, `PaymentProviderId` from `@/lib/payments/types`.
- Produces: `getPaymentProvider(id: PaymentProviderId): PaymentProvider`. (Consumed by Tasks 7, 8, 9.)

> **env note:** the Architecture Contract §5 lists `PAYAPP_USERID/LINKKEY/LINKVAL` + `NEXT_PUBLIC_APP_URL` as required server env. If P0's `src/lib/env.ts` already validates them, no change is needed. If not, add to its zod schema: `PAYAPP_USERID: z.string().min(1)`, `PAYAPP_LINKKEY: z.string().min(1)`, `PAYAPP_LINKVAL: z.string().min(1)`, `NEXT_PUBLIC_APP_URL: z.string().url()`. Also append real values to `.env.local` (server-only keys must NOT be prefixed `NEXT_PUBLIC_`). Tests mock `@/lib/env`, so they do not require live values.

- [ ] **Step 1: Write the failing test** — create `tests/lib/payments/index.test.ts`:
```ts
import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/env', () => ({
  env: {
    PAYAPP_USERID: 'merchant1',
    PAYAPP_LINKKEY: 'LK',
    PAYAPP_LINKVAL: 'LV',
    NEXT_PUBLIC_APP_URL: 'https://app.example.com',
  },
}));

import { getPaymentProvider } from '@/lib/payments';
import { PayAppProvider } from '@/lib/payments/payapp';

describe('getPaymentProvider', () => {
  it('builds a PayAppProvider for "payapp" wired from env', () => {
    const provider = getPaymentProvider('payapp');
    expect(provider).toBeInstanceOf(PayAppProvider);
    expect(provider.id).toBe('payapp');
  });

  it('throws for the not-yet-implemented portone provider', () => {
    expect(() => getPaymentProvider('portone')).toThrow(/portone/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/lib/payments/index.test.ts`  Expected: FAIL — "Cannot find module '@/lib/payments'" (no `index.ts`).

- [ ] **Step 3: Write minimal implementation** — create `src/lib/payments/index.ts`:
```ts
// src/lib/payments/index.ts — payment provider factory (PayApp first; PortOne future).
import { env } from '@/lib/env';
import { PayAppProvider } from '@/lib/payments/payapp';
import type { PaymentProvider, PaymentProviderId } from '@/lib/payments/types';

export function getPaymentProvider(id: PaymentProviderId): PaymentProvider {
  switch (id) {
    case 'payapp':
      return new PayAppProvider({
        userid: env.PAYAPP_USERID,
        linkkey: env.PAYAPP_LINKKEY,
        linkval: env.PAYAPP_LINKVAL,
        appUrl: env.NEXT_PUBLIC_APP_URL,
      });
    case 'portone':
      throw new Error('portone payment provider is not implemented (future adapter)');
    default:
      throw new Error(`unknown payment provider: ${id as string}`);
  }
}
```
Then ensure `.env.local` has the four keys and `src/lib/env.ts` validates them (see env note).

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/lib/payments/index.test.ts`  Expected: PASS (2 tests).

- [ ] **Step 5: Commit** — `git add src/lib/payments/index.ts tests/lib/payments/index.test.ts src/lib/env.ts .env.local && git commit -m "P3: payment provider factory + PayApp env wiring"`

---

### Task 7: Refund flow (`orders.refundOrder`) — paycancel + compensating ledger row

**Files:**
- Modify: `src/lib/orders.ts` (add `refundOrder`)
- Create: `tests/lib/orders.refund.test.ts`

**Interfaces:**
- Consumes: `getPaymentProvider` from `@/lib/payments`; `createAdminClient` from `@/lib/supabase/admin`; `LEDGER_REASON` from `@/lib/constants`; `getOrderById`, `markOrderRefunded` (same module).
- Produces: `refundOrder(orderId) → { ok: boolean; refundedMinor: number }`.

> **Compensating-row design (money integrity):** a payment refund must *claw back* purchased credits, so we insert a `credits_ledger` row with **negative** `delta` and `reason='refund'` (the append-only ledger stays the source of truth; the trigger updates the cache). The purchase's `mul_no` is already used by the grant row (UNIQUE), so the clawback row sets `provider_payment_id = null`. The `BEFORE INSERT` balance guard rejects any row driving balance < 0, so we **clamp** the clawback to the user's current balance (credits already spent on generation are not re-created). This is intentional: we always execute the PG cancel; the ledger records what can be reclaimed. `order_id` links the row for audit. Partial refunds are **deferred** (full-amount cancel only in P3).

- [ ] **Step 1: Write the failing test** — create `tests/lib/orders.refund.test.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const tableResults: Record<string, unknown> = {};
const calls: Array<[string, string, unknown]> = [];
const refundMock = vi.fn();

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      insert: (row: unknown) => { calls.push(['insert', table, row]); return { error: null }; },
      update: (row: unknown) => ({ eq: () => { calls.push(['update', table, row]); return { error: null }; } }),
      select: () => ({ eq: () => ({
        maybeSingle: () => ({ data: tableResults[table] ?? null, error: null }),
        single: () => ({ data: tableResults[table] ?? null, error: null }),
      }) }),
    }),
  }),
}));

vi.mock('@/lib/payments', () => ({
  getPaymentProvider: () => ({ refund: refundMock }),
}));

import { refundOrder } from '@/lib/orders';

beforeEach(() => {
  calls.length = 0;
  refundMock.mockReset();
  for (const k of Object.keys(tableResults)) delete tableResults[k];
  tableResults.orders = {
    id: 'order-1', user_id: 'user-1', provider: 'payapp', provider_payment_id: 'mul-999',
    amount_minor: 6600, currency: 'KRW', credits_granted: 8, status: 'paid',
    raw_payload: null, created_at: '2026-07-03T00:00:00Z',
  };
});

describe('refundOrder', () => {
  it('cancels at PayApp, claws back credits (clamped), and marks the order refunded', async () => {
    refundMock.mockResolvedValue({ ok: true, refundedMinor: 6600 });
    tableResults.profiles = { credit_balance: 8 }; // all 8 credits still available

    const result = await refundOrder('order-1');
    expect(result).toEqual({ ok: true, refundedMinor: 6600 });
    expect(refundMock).toHaveBeenCalledWith('mul-999', 6600);

    const ledger = calls.find((c) => c[0] === 'insert' && c[1] === 'credits_ledger')?.[2] as Record<string, unknown>;
    expect(ledger.delta).toBe(-8);
    expect(ledger.reason).toBe('refund');
    expect(ledger.order_id).toBe('order-1');
    expect(ledger.provider_payment_id).toBeNull();

    const orderUpdate = calls.find((c) => c[0] === 'update' && c[1] === 'orders')?.[2] as Record<string, unknown>;
    expect(orderUpdate.status).toBe('refunded');
  });

  it('clamps the clawback to the current balance when credits were already spent', async () => {
    refundMock.mockResolvedValue({ ok: true, refundedMinor: 6600 });
    tableResults.profiles = { credit_balance: 3 }; // user spent 5 of 8

    await refundOrder('order-1');
    const ledger = calls.find((c) => c[0] === 'insert' && c[1] === 'credits_ledger')?.[2] as Record<string, unknown>;
    expect(ledger.delta).toBe(-3);
  });

  it('does not touch the ledger or order when PayApp refuses the cancel', async () => {
    refundMock.mockResolvedValue({ ok: false, refundedMinor: 0 });
    const result = await refundOrder('order-1');
    expect(result.ok).toBe(false);
    expect(calls.some((c) => c[1] === 'credits_ledger')).toBe(false);
    expect(calls.some((c) => c[0] === 'update' && c[1] === 'orders')).toBe(false);
  });

  it('refuses to refund an order that is not paid', async () => {
    tableResults.orders = { ...(tableResults.orders as object), status: 'pending' };
    await expect(refundOrder('order-1')).rejects.toThrow(/not paid/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/lib/orders.refund.test.ts`  Expected: FAIL — "refundOrder is not a function" / import error.

- [ ] **Step 3: Write minimal implementation** — in `src/lib/orders.ts`, add imports `import { getPaymentProvider } from '@/lib/payments';` and `import { LEDGER_REASON } from '@/lib/constants';`, then append:
```ts
export async function refundOrder(orderId: string): Promise<{ ok: boolean; refundedMinor: number }> {
  const order = await getOrderById(orderId);
  if (!order) throw new Error('refundOrder: order not found');
  if (order.status !== 'paid') {
    throw new Error(`refundOrder: order not paid (status=${order.status})`);
  }

  const provider = getPaymentProvider(order.provider);
  const refund = await provider.refund(order.providerPaymentId, order.amountMinor);
  if (!refund.ok) return { ok: false, refundedMinor: 0 };

  const supabase = createAdminClient();
  // Claw back granted credits, clamped to the current balance so the append-only
  // ledger's balance guard (>= 0) never rejects the refund. mul_no is already used
  // by the purchase grant row (UNIQUE) -> this compensating row keeps it null.
  const { data: profile, error: pErr } = await supabase
    .from('profiles')
    .select('credit_balance')
    .eq('id', order.userId)
    .single();
  if (pErr) throw new Error(`refundOrder: balance lookup failed: ${pErr.message}`);

  const balance = (profile as { credit_balance: number }).credit_balance;
  const clawback = Math.min(order.creditsGranted, balance);
  if (clawback > 0) {
    const { error: lErr } = await supabase.from('credits_ledger').insert({
      user_id: order.userId,
      delta: -clawback,
      reason: LEDGER_REASON.REFUND,
      order_id: order.id,
      provider_payment_id: null,
    });
    if (lErr) throw new Error(`refundOrder: ledger clawback failed: ${lErr.message}`);
  }

  await markOrderRefunded(order.id);
  return { ok: true, refundedMinor: refund.refundedMinor };
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/lib/orders.refund.test.ts`  Expected: PASS (4 tests).

- [ ] **Step 5: Commit** — `git add src/lib/orders.ts tests/lib/orders.refund.test.ts && git commit -m "P3: refundOrder (paycancel + compensating clawback ledger row)"`

---

### Task 8: Checkout server action (`src/app/actions/checkout.ts`)

**Files:**
- Create: `src/app/actions/checkout.ts`
- Create: `tests/app/actions/checkout.test.ts`

**Interfaces:**
- Consumes: `createClient` from `@/lib/supabase/server` (`auth.getClaims()`); `getCreditPack` from `@/lib/payments/types`; `getPaymentProvider` from `@/lib/payments`; `createPendingOrder`, `attachProviderPaymentId` from `@/lib/orders`; `z` from `zod`.
- Produces: `startCheckout(input: { packId: string }): Promise<{ payUrl: string }>`.

> **Order of operations (matches deliverable):** authenticate → resolve pack → `createPendingOrder` (var1 = orderId is now known) → `provider.createCheckout({ orderId, … })` → `attachProviderPaymentId(orderId, mul_no)` → return `payUrl` for the browser to redirect to. Credits are **never** granted here — only in the webhook (Task 9).

- [ ] **Step 1: Write the failing test** — create `tests/app/actions/checkout.test.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const getClaims = vi.fn();
const createPendingOrder = vi.fn();
const attachProviderPaymentId = vi.fn();
const createCheckout = vi.fn();

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getClaims } }),
}));
vi.mock('@/lib/orders', () => ({ createPendingOrder, attachProviderPaymentId }));
vi.mock('@/lib/payments', () => ({ getPaymentProvider: () => ({ createCheckout }) }));

import { startCheckout } from '@/app/actions/checkout';

beforeEach(() => {
  getClaims.mockReset();
  createPendingOrder.mockReset();
  attachProviderPaymentId.mockReset();
  createCheckout.mockReset();
  getClaims.mockResolvedValue({ data: { claims: { sub: 'user-1' } }, error: null });
  createPendingOrder.mockResolvedValue({ orderId: 'order-1' });
  createCheckout.mockResolvedValue({ payUrl: 'https://payapp.kr/pay/abc', providerPaymentId: 'mul-999' });
});

describe('startCheckout', () => {
  it('creates a pending order, opens PayApp checkout, attaches mul_no, and returns payUrl', async () => {
    const result = await startCheckout({ packId: 'pack_basic' });
    expect(result).toEqual({ payUrl: 'https://payapp.kr/pay/abc' });

    expect(createPendingOrder).toHaveBeenCalledWith({
      userId: 'user-1', provider: 'payapp', amountMinor: 6600, creditsGranted: 8,
    });
    expect(createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', orderId: 'order-1', amountMinor: 6600, creditsGranted: 8 }),
    );
    expect(attachProviderPaymentId).toHaveBeenCalledWith('order-1', 'mul-999');
  });

  it('rejects an unknown pack before creating any order', async () => {
    await expect(startCheckout({ packId: 'ghost' })).rejects.toThrow(/unknown credit pack/);
    expect(createPendingOrder).not.toHaveBeenCalled();
  });

  it('rejects when the caller is not authenticated', async () => {
    getClaims.mockResolvedValue({ data: null, error: null });
    await expect(startCheckout({ packId: 'pack_basic' })).rejects.toThrow(/not authenticated/);
    expect(createPendingOrder).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/app/actions/checkout.test.ts`  Expected: FAIL — "Cannot find module '@/app/actions/checkout'".

- [ ] **Step 3: Write minimal implementation** — create `src/app/actions/checkout.ts`:
```ts
// src/app/actions/checkout.ts — server action: create pending order + PayApp payurl (var1=order_id).
'use server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { getCreditPack } from '@/lib/payments/types';
import { getPaymentProvider } from '@/lib/payments';
import { createPendingOrder, attachProviderPaymentId } from '@/lib/orders';

const schema = z.object({ packId: z.string().min(1) });

export async function startCheckout(input: { packId: string }): Promise<{ payUrl: string }> {
  const { packId } = schema.parse(input);

  const pack = getCreditPack(packId);
  if (!pack) throw new Error('startCheckout: unknown credit pack');

  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (error || !userId) throw new Error('startCheckout: not authenticated');

  const { orderId } = await createPendingOrder({
    userId,
    provider: 'payapp',
    amountMinor: pack.amountMinor,
    creditsGranted: pack.credits,
  });

  const provider = getPaymentProvider('payapp');
  const checkout = await provider.createCheckout({
    userId,
    orderId, // -> PayApp var1
    goodName: pack.nameKo,
    amountMinor: pack.amountMinor,
    creditsGranted: pack.credits,
  });

  await attachProviderPaymentId(orderId, checkout.providerPaymentId);
  return { payUrl: checkout.payUrl };
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/app/actions/checkout.test.ts`  Expected: PASS (3 tests).

- [ ] **Step 5: Commit** — `git add src/app/actions/checkout.ts tests/app/actions/checkout.test.ts && git commit -m "P3: checkout server action (pending order -> PayApp payurl, var1=order_id)"`

---

### Task 9: Feedback webhook route (`src/app/api/payapp/webhook/route.ts`)

**Files:**
- Create: `src/app/api/payapp/webhook/route.ts`
- Create: `tests/app/api/payapp/webhook.test.ts`

**Interfaces:**
- Consumes: `getPaymentProvider` from `@/lib/payments`; `getOrderById`, `markOrderPaid` from `@/lib/orders`; `grantPurchase` from `@/lib/credits` (P2); `PAYAPP` from `@/lib/constants`.
- Produces: `POST(request: Request): Promise<Response>` at `ROUTE.PAYAPP_WEBHOOK` (`/api/payapp/webhook`). `export const runtime = 'nodejs'; export const dynamic = 'force-dynamic';`

> **Webhook contract:** parse the form-encoded body → `verifyFeedback` → if verified+complete, look up the order by `var1`, confirm the **price matches** the stored order, then `markOrderPaid` + `grantPurchase` (idempotent on `mul_no`). **Always respond HTTP 200 body `SUCCESS`** (even for unverified/duplicate/price-mismatch requests) so PayApp stops retrying — but grant credits **only** on the verified, price-matched, completed path. Grants are retry-safe via the `provider_payment_id` UNIQUE constraint (`grantPurchase` returns `granted:false` on replay). Never a 302 redirect.

- [ ] **Step 1: Write the failing test** — create `tests/app/api/payapp/webhook.test.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PAYAPP } from '@/lib/constants';

const verifyFeedback = vi.fn();
const getOrderById = vi.fn();
const markOrderPaid = vi.fn();
const grantPurchase = vi.fn();

vi.mock('@/lib/payments', () => ({ getPaymentProvider: () => ({ verifyFeedback }) }));
vi.mock('@/lib/orders', () => ({ getOrderById, markOrderPaid }));
vi.mock('@/lib/credits', () => ({ grantPurchase }));

import { POST } from '@/app/api/payapp/webhook/route';

const order = {
  id: 'order-1', userId: 'user-1', provider: 'payapp', providerPaymentId: 'mul-999',
  amountMinor: 6600, currency: 'KRW', creditsGranted: 8, status: 'pending',
  rawPayload: null, createdAt: '2026-07-03T00:00:00Z',
};

function webhookRequest(fields: Record<string, string>) {
  return new Request('https://app.example.com/api/payapp/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
}

beforeEach(() => {
  verifyFeedback.mockReset(); getOrderById.mockReset(); markOrderPaid.mockReset(); grantPurchase.mockReset();
  grantPurchase.mockResolvedValue({ granted: true });
});

describe('POST /api/payapp/webhook', () => {
  it('grants credits and returns 200 SUCCESS on a verified, price-matched, complete payment', async () => {
    verifyFeedback.mockResolvedValue({ ok: true, orderId: 'order-1', providerPaymentId: 'mul-999', amountMinor: 6600, status: 'paid' });
    getOrderById.mockResolvedValue(order);

    const res = await POST(webhookRequest({ userid: 'merchant1', linkval: 'LV', var1: 'order-1', mul_no: 'mul-999', price: '6600', pay_state: '4' }));

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(PAYAPP.FEEDBACK_OK_BODY);
    expect(markOrderPaid).toHaveBeenCalledWith('order-1', expect.objectContaining({ mul_no: 'mul-999' }));
    expect(grantPurchase).toHaveBeenCalledWith({ userId: 'user-1', amount: 8, orderId: 'order-1', providerPaymentId: 'mul-999' });
  });

  it('does NOT grant on a signature/verification failure but still answers 200 SUCCESS', async () => {
    verifyFeedback.mockResolvedValue({ ok: false, orderId: 'order-1', providerPaymentId: 'mul-999', amountMinor: 6600, status: 'failed' });

    const res = await POST(webhookRequest({ userid: 'attacker', linkval: 'WRONG', var1: 'order-1', mul_no: 'mul-999', price: '6600', pay_state: '4' }));

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(PAYAPP.FEEDBACK_OK_BODY);
    expect(grantPurchase).not.toHaveBeenCalled();
  });

  it('does NOT grant when the reported price does not match the stored order', async () => {
    verifyFeedback.mockResolvedValue({ ok: true, orderId: 'order-1', providerPaymentId: 'mul-999', amountMinor: 100, status: 'paid' });
    getOrderById.mockResolvedValue(order); // order.amountMinor = 6600

    const res = await POST(webhookRequest({ userid: 'merchant1', linkval: 'LV', var1: 'order-1', mul_no: 'mul-999', price: '100', pay_state: '4' }));

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(PAYAPP.FEEDBACK_OK_BODY);
    expect(grantPurchase).not.toHaveBeenCalled();
  });

  it('is idempotent: a replay still answers 200 SUCCESS (grantPurchase no-ops)', async () => {
    verifyFeedback.mockResolvedValue({ ok: true, orderId: 'order-1', providerPaymentId: 'mul-999', amountMinor: 6600, status: 'paid' });
    getOrderById.mockResolvedValue(order);
    grantPurchase.mockResolvedValue({ granted: false }); // already granted

    const res = await POST(webhookRequest({ userid: 'merchant1', linkval: 'LV', var1: 'order-1', mul_no: 'mul-999', price: '6600', pay_state: '4' }));
    expect(await res.text()).toBe(PAYAPP.FEEDBACK_OK_BODY);
    expect(grantPurchase).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/app/api/payapp/webhook.test.ts`  Expected: FAIL — "Cannot find module '@/app/api/payapp/webhook/route'".

- [ ] **Step 3: Write minimal implementation** — create `src/app/api/payapp/webhook/route.ts`:
```ts
// src/app/api/payapp/webhook/route.ts — PayApp feedback webhook.
// Verifies + idempotently grants credits; MUST respond HTTP 200 body 'SUCCESS'.
import { getPaymentProvider } from '@/lib/payments';
import { getOrderById, markOrderPaid } from '@/lib/orders';
import { grantPurchase } from '@/lib/credits';
import { PAYAPP } from '@/lib/constants';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function success(): Response {
  // 200 + body 'SUCCESS' tells PayApp the callback was consumed (no 302, or delivery fails).
  return new Response(PAYAPP.FEEDBACK_OK_BODY, {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}

export async function POST(request: Request): Promise<Response> {
  const raw = await request.text();
  const form = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>;

  const provider = getPaymentProvider('payapp');
  const result = await provider.verifyFeedback(form);

  // Unverified / not-complete: ack to stop retries, grant nothing.
  if (!result.ok) return success();

  const order = await getOrderById(result.orderId);
  // Unknown order, or price tampering: ack (stop retries) but never grant.
  if (!order || order.amountMinor !== result.amountMinor) return success();

  // Mark paid, then idempotently grant (UNIQUE on provider_payment_id makes replays no-op).
  await markOrderPaid(order.id, form);
  await grantPurchase({
    userId: order.userId,
    amount: order.creditsGranted,
    orderId: order.id,
    providerPaymentId: result.providerPaymentId,
  });

  return success();
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/app/api/payapp/webhook.test.ts`  Expected: PASS (4 tests).

- [ ] **Step 5: Commit** — `git add src/app/api/payapp/webhook/route.ts tests/app/api/payapp/webhook.test.ts && git commit -m "P3: PayApp feedback webhook (verify + price-check + idempotent grant + 200 SUCCESS)"`

---

### Task 10: Billing page + Buy button + i18n strings

**Files:**
- Create: `src/app/[locale]/billing/page.tsx`
- Create: `src/components/billing/BuyButton.tsx`
- Modify: `messages/ko.json` (add `billing` block)
- Modify: `messages/en.json` (add `billing` block)
- Create: `tests/components/billing/buyButton.logic.test.ts`

**Interfaces:**
- Consumes: `CREDIT_PACKS`, `formatKrw` from `@/lib/payments/types`; `startCheckout` from `@/app/actions/checkout`; `getTranslations` (next-intl server).
- Produces: default-exported `BillingPage` (server component); `BuyButton` (client component); `resolveCheckoutError(err)` helper (exported from `BuyButton.tsx` for unit testing).

> **Why this test shape:** RSC pages and `useTransition`/`window.location` are awkward to unit-test in a node env, so the runtime deliverable is verified by typecheck + build (Step 4), and the small pure branch that turns a thrown error into a user-facing message is unit-tested directly (`resolveCheckoutError`). The redirect uses `window.location.assign(payUrl)` — the browser navigates to PayApp's `payurl`; credits are only granted later via the webhook.

- [ ] **Step 1: Write the failing test** — create `tests/components/billing/buyButton.logic.test.ts`:
```ts
import { describe, it, expect, vi } from 'vitest';

// BuyButton.tsx imports the checkout server action, which transitively pulls in
// @/lib/payments -> @/lib/env (zod-parsed at module load -> throws without live
// PayApp env). Mock the action so importing the component stays a pure unit test.
vi.mock('@/app/actions/checkout', () => ({ startCheckout: vi.fn() }));

import { resolveCheckoutError } from '@/components/billing/BuyButton';

describe('resolveCheckoutError', () => {
  it('returns the Error message when available', () => {
    expect(resolveCheckoutError(new Error('not authenticated'))).toBe('not authenticated');
  });
  it('falls back to a generic Korean message for non-Error throwables', () => {
    expect(resolveCheckoutError('boom')).toBe('결제를 시작할 수 없습니다. 다시 시도해 주세요.');
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run tests/components/billing/buyButton.logic.test.ts`  Expected: FAIL — "Cannot find module '@/components/billing/BuyButton'".

- [ ] **Step 3: Write minimal implementation** — create `src/components/billing/BuyButton.tsx`:
```tsx
'use client';
import { useState, useTransition } from 'react';
import { startCheckout } from '@/app/actions/checkout';

export function resolveCheckoutError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return '결제를 시작할 수 없습니다. 다시 시도해 주세요.';
}

export function BuyButton({ packId, label }: { packId: string; label: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div>
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            try {
              const { payUrl } = await startCheckout({ packId });
              window.location.assign(payUrl); // redirect to PayApp payurl
            } catch (err) {
              setError(resolveCheckoutError(err));
            }
          })
        }
      >
        {pending ? '이동 중…' : label}
      </button>
      {error ? (
        <p role="alert" style={{ color: 'crimson' }}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
```
Then create `src/app/[locale]/billing/page.tsx`:
```tsx
// src/app/[locale]/billing/page.tsx — credit pack purchase UI.
import { getTranslations } from 'next-intl/server';
import { CREDIT_PACKS, formatKrw } from '@/lib/payments/types';
import { BuyButton } from '@/components/billing/BuyButton';

export default async function BillingPage() {
  const t = await getTranslations('billing');
  return (
    <main>
      <h1>{t('title')}</h1>
      <ul>
        {CREDIT_PACKS.map((pack) => (
          <li key={pack.id}>
            <h2>{pack.nameKo}</h2>
            <p>
              {pack.credits} {t('creditsUnit')}
            </p>
            <p>{formatKrw(pack.amountMinor)}</p>
            <BuyButton packId={pack.id} label={t('buy')} />
          </li>
        ))}
      </ul>
      <p>{t('notice')}</p>
    </main>
  );
}
```
Add a `billing` block to `messages/ko.json`:
```json
"billing": {
  "title": "크레딧 충전",
  "creditsUnit": "크레딧",
  "buy": "구매하기",
  "notice": "결제는 페이앱(PayApp)을 통해 안전하게 처리됩니다. 크레딧은 결제 완료 후 지급됩니다."
}
```
Add the matching `billing` block to `messages/en.json`:
```json
"billing": {
  "title": "Buy credits",
  "creditsUnit": "credits",
  "buy": "Buy",
  "notice": "Payments are processed securely via PayApp. Credits are granted after payment completes."
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run tests/components/billing/buyButton.logic.test.ts && npx tsc --noEmit`  Expected: PASS (2 tests) and no type errors (billing page + BuyButton compile).

- [ ] **Step 5: Commit** — `git add src/app/[locale]/billing/page.tsx src/components/billing/BuyButton.tsx messages/ko.json messages/en.json tests/components/billing/buyButton.logic.test.ts && git commit -m "P3: billing page + BuyButton + i18n strings"`

---

## Final verification (run after all tasks)

- [ ] **Full suite:** Run `npm run test` — Expected: PASS (all P3 suites green).
- [ ] **Typecheck:** Run `npx tsc --noEmit` — Expected: no errors.
- [ ] **Lint/build:** Run `npm run build` — Expected: success (webhook route uses `runtime='nodejs'`, `dynamic='force-dynamic'`; billing page under `[locale]`).
- [ ] **Manual E2E (staging, requires PayApp merchant test creds):** open `/ko/billing` → click a pack → land on PayApp `payurl` → complete a sandbox payment → confirm the feedback webhook returns `200 SUCCESS`, `orders.status='paid'`, and a `credits_ledger` `purchase` row (delta = pack credits) exists exactly once; re-deliver the same feedback → still `200 SUCCESS`, still exactly one ledger row (idempotency). Then `refundOrder(orderId)` → PayApp `paycancel` succeeds, order becomes `refunded`, a negative `refund` ledger row appears. **This step is deferred to P5 hardening if live PayApp merchant onboarding (business-status review / 보증보험) is not yet complete — see spec §9.**

## Explicitly deferred (not silently dropped)

- **Partial refunds** (`cancelprice`): P3 refunds the full order amount only. Partial-cancel support is deferred.
- **PortOne adapter:** factory throws for `'portone'`; the second provider is a future milestone (spec §9).
- **`returnurl` completion page** (`/ko/billing/complete`) polish and the pricing page (`/[locale]/pricing`) are P4 (productization). P3 points `returnurl` at `/ko/billing`.
- **Kakao Pay / business-status (사업자) review, settlement/fee configuration, digital-goods 업종심사, 보증보험:** operational PayApp onboarding items (spec §9 "런칭 전 확인") — outside code scope, tracked for P5/launch.
- **Live PayApp integration test** requires merchant test credentials; unit tests fully mock `fetch`, the admin/secret-key Supabase client, and the P2 `grantPurchase`. No live network or DB is contacted by `npm run test`.
