# P4 — Productization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the productization layer — seeded style presets, a style+aspect picker, a PIPA consent+age gate before upload, a results gallery with owner-scoped watermark-free HD download, and a localized (ko default / en) pricing UI — so a user can complete the full happy path end-to-end.
**Architecture:** New pure/server helpers (`download`, `presets`, `pricing`) are unit-tested in isolation; interactive pieces (`PresetGrid`, `ConsentAgeGate`, gallery) are React client components tested with Testing Library under `NextIntlClientProvider`; RSC pages (`create/style`, `pricing`) are thin wiring tested by invoking the async component with mocked data sources. All money/job/order reads stay SELECT-own (RLS); the only privileged write path reused is the `sb_secret_` admin client for signing storage URLs. i18n is completed by adding four namespaces to both message files and enforcing ko/en key parity with a test.
**Tech Stack:** Next.js 16.2.x (App Router, RSC + server actions, Node runtime) · React 19.2.x · Tailwind v4 · next-intl · @supabase/ssr + @supabase/supabase-js · zod v4 · TypeScript 5 · Vitest + @testing-library/react + jsdom.

## Global Constraints
- **Framework floors:** Next.js **16.2.x** (App Router, Turbopack, Node runtime for server code). React 19.2.x. Tailwind v4. zod v4. TypeScript 5.
- **AI SDK:** if the Vercel AI SDK is used it MUST be **v7** (`ai@7` + `@ai-sdk/gateway`); fallbacks `@ai-sdk/openai`, `@google/genai`. Primary generation path uses the **OpenAI SDK `images.edit`** directly.
- **Supabase auth model:** asymmetric JWT + new key format `sb_publishable_*` (client) / `sb_secret_*` (server). **Secret keys are server-only — never `NEXT_PUBLIC_`.** Use `getClaims()`/`getUser()`, never trust `getSession()` for authz.
- **@supabase/ssr cookies:** always use the `getAll`/`setAll` cookie interface (never `get`/`set`/`remove`). Three clients: browser, server, middleware.
- **Money integrity:** ALL credit/job/order writes happen **server-side with the secret key**. RLS grants **SELECT own only**; clients have **no INSERT/UPDATE/DELETE** on `credits_ledger`, `generation_jobs`, `orders`, `profiles`. Balance truth = `credits_ledger` (append-only); `profiles.credit_balance` is a trigger-maintained cache.
- **No inline generation.** Generation is always queue + async worker. `after()`/`waitUntil` are forbidden. Dispatch = atomic (ledger debit + job insert) in one transaction, then queue publish with idempotency key = `job_id`.
- **`gpt-image-2` has NO `input_fidelity` param** (M0: returns 400). Do not send it. Identity preserved by reference image alone.
- **Latency reality:** `gpt-image-2` edit is ~75–172s/image at default quality. Batches MUST parallel fan-out, previews MUST use `quality: 'low'`, completed images stream as they finish. Worker `maxDuration` 300s (800s on Pro).
- **PayApp webhook:** must respond **HTTP 200 with body `SUCCESS`** (no 302). Grant idempotent on `mul_no` (UNIQUE). Payment secrets are server env only. **Never grant credits from `returnurl`** — only from the authenticated feedback webhook.
- **i18n:** `ko` is the default locale, `en` available, i18n-ready structure (next-intl). Korea-first copy.
- **Privacy (PIPA):** uploaded faces = sensitive biometric data — explicit consent, age gate, retention limit, cross-border transfer (OpenAI/Google US) consent. AI-generated disclosure on all outputs; Gemini SynthID is non-removable.
- **Regions:** pin Supabase + Vercel to APAC.

---

## Assumptions about P0–P3 deliverables (consumed, not built here)

These modules already exist (this milestone dependsOn P0/P1/P2/P3). Referenced by their conventional exports; if an earlier milestone named them differently, adjust the import only.

- `@/lib/types.ts` — `StylePreset`, `AspectRatio`, `GenerationJob`, `ModelId` (contract §4).
- `@/lib/constants.ts` — `BUCKET`, `JOB_STATUS`, `DEFAULTS` (contract §6).
- `@/lib/supabase/server.ts` — `export async function createClient(): Promise<SupabaseClient>` (RSC/action server client, `getAll`/`setAll` cookies).
- `@/lib/supabase/client.ts` — `export function createClient(): SupabaseClient` (browser client, publishable key).
- `@/lib/supabase/admin.ts` — `export function createAdminClient(): SupabaseClient` (`sb_secret_` key, RLS bypass).
- `@/i18n/routing.ts` — next-intl navigation exports: `export const { Link, redirect, usePathname, useRouter, getPathname } = createNavigation(routing);`.
- `messages/ko.json`, `messages/en.json` — exist with P0 keys; ko/en already at key parity.
- `src/app/[locale]/create/upload/page.tsx` — P1 upload step (modified in Task 7 to mount the gate).

---

### Task 1: Test harness + owner-scoped signed download helper
**Files:**
- Create: `vitest.config.ts`
- Create: `vitest.setup.ts`
- Create: `test/empty-module.ts`
- Modify: `package.json` (add `test` script + devDependencies)
- Create: `src/lib/download.ts`
- Test: `src/lib/download.test.ts`
**Interfaces:**
- Consumes: `createAdminClient(): SupabaseClient` from `@/lib/supabase/admin`; `BUCKET` from `@/lib/constants`.
- Produces: `createSignedDownloadUrl(objectPath: string, expiresIn?: number): Promise<string>` — signs an object in the private `generated` bucket via the secret-key admin client.

- [ ] **Step 1: Write the failing test** — establishes the whole harness (jsdom + RTL + `server-only` alias). Create `src/lib/download.test.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const createSignedUrl = vi.fn();
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    storage: { from: () => ({ createSignedUrl }) },
  }),
}));

import { createSignedDownloadUrl } from './download';

describe('createSignedDownloadUrl', () => {
  beforeEach(() => createSignedUrl.mockReset());

  it('returns the signed url for an object in the generated bucket', async () => {
    createSignedUrl.mockResolvedValue({
      data: { signedUrl: 'https://x.supabase.co/storage/v1/object/sign/generated/u1/a.png?token=abc' },
      error: null,
    });
    await expect(createSignedDownloadUrl('u1/a.png')).resolves.toBe(
      'https://x.supabase.co/storage/v1/object/sign/generated/u1/a.png?token=abc',
    );
  });

  it('throws when supabase returns an error', async () => {
    createSignedUrl.mockResolvedValue({ data: null, error: { message: 'boom' } });
    await expect(createSignedDownloadUrl('u1/a.png')).rejects.toThrow(/signed_url_failed/);
  });
});
```
  Also create the harness files now (needed for the test to run):
  `test/empty-module.ts`:
```ts
export {};
```
  `vitest.setup.ts`:
```ts
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => cleanup());
```
  `vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tsconfigPaths from 'vite-tsconfig-paths';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [tsconfigPaths(), react()],
  resolve: {
    alias: {
      // server-only throws if imported outside an RSC; stub it for tests.
      'server-only': fileURLToPath(new URL('./test/empty-module.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest.setup.ts'],
  },
});
```
  Add to `package.json` `scripts`: `"test": "vitest run"`, and install devDeps (next step runs the install).

- [ ] **Step 2: Run test to verify it fails** — Run: `npm i -D vitest@^3 @vitejs/plugin-react@^5 vite-tsconfig-paths@^5 jsdom@^25 @testing-library/react@^16 @testing-library/user-event@^14 @testing-library/jest-dom@^6 && npx vitest run src/lib/download.test.ts`  Expected: FAIL with "Failed to resolve import './download'" (module not created yet).

- [ ] **Step 3: Write minimal implementation** — Create `src/lib/download.ts`:
```ts
import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';
import { BUCKET } from '@/lib/constants';

/** Default signed-URL lifetime: 1 hour. */
const DEFAULT_EXPIRES_IN = 60 * 60;

/**
 * Sign a private object in the `generated` bucket using the secret-key admin
 * client. Callers MUST enforce ownership (see src/app/actions/download.ts) —
 * this helper does not check who owns `objectPath`.
 *
 * `{ download: true }` adds a `&download=` disposition so the browser saves the
 * HD file instead of navigating to it — the bare HTML `download` attribute is
 * ignored for cross-origin (Supabase) URLs. Content-Disposition on a subresource
 * does NOT affect `<img src>` rendering, so the same URL still previews.
 */
export async function createSignedDownloadUrl(
  objectPath: string,
  expiresIn: number = DEFAULT_EXPIRES_IN,
): Promise<string> {
  const admin = createAdminClient();
  const { data, error } = await admin.storage
    .from(BUCKET.GENERATED)
    .createSignedUrl(objectPath, expiresIn, { download: true });
  if (error || !data) {
    throw new Error(`signed_url_failed: ${error?.message ?? 'unknown'}`);
  }
  return data.signedUrl;
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run src/lib/download.test.ts`  Expected: PASS (2 tests).

- [ ] **Step 5: Commit** — `git add vitest.config.ts vitest.setup.ts test/empty-module.ts package.json package-lock.json src/lib/download.ts src/lib/download.test.ts && git commit -m "P4: test harness + signed download URL helper"`

---

### Task 2: Owner-scoped download server action
**Files:**
- Create: `src/app/actions/download.ts`
- Test: `src/app/actions/download.test.ts`
**Interfaces:**
- Consumes: `createClient()` from `@/lib/supabase/server` (for `auth.getUser()`); `createSignedDownloadUrl` from `@/lib/download`.
- Produces: `getDownloadUrl(objectPath: string): Promise<DownloadResult>` where `interface DownloadResult { ok: boolean; url?: string; error?: string }`. Rejects unauthenticated callers, and callers requesting a path outside their own `{uid}/` prefix (including `..` traversal); otherwise returns a signed URL.

- [ ] **Step 1: Write the failing test** — Create `src/app/actions/download.test.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const getUser = vi.fn();
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser } }),
}));

const createSignedDownloadUrl = vi.fn();
vi.mock('@/lib/download', () => ({ createSignedDownloadUrl }));

import { getDownloadUrl } from './download';

describe('getDownloadUrl', () => {
  beforeEach(() => {
    getUser.mockReset();
    createSignedDownloadUrl.mockReset();
  });

  it('rejects an unauthenticated caller', async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect(await getDownloadUrl('u1/a.png')).toEqual({ ok: false, error: 'unauthenticated' });
    expect(createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("forbids another user's object path", async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'u1' } } });
    expect(await getDownloadUrl('u2/a.png')).toEqual({ ok: false, error: 'forbidden' });
    expect(createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it('forbids path traversal even under own prefix', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'u1' } } });
    expect(await getDownloadUrl('u1/../u2/a.png')).toEqual({ ok: false, error: 'forbidden' });
  });

  it('signs an object under the caller own prefix', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'u1' } } });
    createSignedDownloadUrl.mockResolvedValue('https://signed/u1/a.png');
    expect(await getDownloadUrl('u1/a.png')).toEqual({ ok: true, url: 'https://signed/u1/a.png' });
    expect(createSignedDownloadUrl).toHaveBeenCalledWith('u1/a.png');
  });

  it('reports the underlying error when signing fails', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'u1' } } });
    createSignedDownloadUrl.mockRejectedValue(new Error('signed_url_failed: boom'));
    expect(await getDownloadUrl('u1/a.png')).toEqual({ ok: false, error: 'signed_url_failed: boom' });
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run src/app/actions/download.test.ts`  Expected: FAIL with "Failed to resolve import './download'" (action not created yet).

- [ ] **Step 3: Write minimal implementation** — Create `src/app/actions/download.ts`:
```ts
'use server';

import { createClient } from '@/lib/supabase/server';
import { createSignedDownloadUrl } from '@/lib/download';

export interface DownloadResult {
  ok: boolean;
  url?: string;
  error?: string;
}

/**
 * Issue a signed download URL for a watermark-free HD output, but ONLY for
 * objects that live under the authenticated caller's own `{uid}/` prefix in
 * the private `generated` bucket. This is the sole ownership guard — the
 * signing helper itself uses the RLS-bypassing secret key.
 */
export async function getDownloadUrl(objectPath: string): Promise<DownloadResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'unauthenticated' };

  const prefix = `${user.id}/`;
  if (!objectPath.startsWith(prefix) || objectPath.includes('..')) {
    return { ok: false, error: 'forbidden' };
  }

  try {
    const url = await createSignedDownloadUrl(objectPath);
    return { ok: true, url };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run src/app/actions/download.test.ts`  Expected: PASS (5 tests).

- [ ] **Step 5: Commit** — `git add src/app/actions/download.ts src/app/actions/download.test.ts && git commit -m "P4: owner-scoped download server action"`

---

### Task 3: Seed launch style presets (migration 0003)
**Files:**
- Create: `supabase/migrations/0003_seed_style_presets.sql`
- Test: `src/lib/seed-presets.test.ts`
**Interfaces:**
- Consumes: the `public.style_presets` table + `default_model` CHECK from `0001_init_schema.sql` (contract §3).
- Produces: 10 active seed presets across intents `trendy` / `corporate` / `seasonal`, all `default_model = 'gpt_image_2'`, unique slugs, `on conflict (slug) do nothing` (re-runnable). The test is a **static** validation of the SQL file (no DB needed); a DB apply is exercised in the integration note below.

- [ ] **Step 1: Write the failing test** — Create `src/lib/seed-presets.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const sql = readFileSync(
  fileURLToPath(new URL('../../supabase/migrations/0003_seed_style_presets.sql', import.meta.url)),
  'utf8',
);

describe('0003_seed_style_presets.sql', () => {
  it('inserts into public.style_presets and is re-runnable', () => {
    expect(sql).toMatch(/insert\s+into\s+public\.style_presets/i);
    expect(sql).toMatch(/on\s+conflict\s*\(\s*slug\s*\)\s+do\s+nothing/i);
  });

  it('seeds 8-12 presets with unique lowercase slugs', () => {
    const slugs = [...sql.matchAll(/^\s{2}\('([a-z0-9_]+)',/gm)].map((m) => m[1]);
    expect(slugs.length).toBeGreaterThanOrEqual(8);
    expect(slugs.length).toBeLessThanOrEqual(12);
    expect(new Set(slugs).size).toBe(slugs.length); // unique
  });

  it('only uses the allowed default_model value gpt_image_2', () => {
    const models = [...sql.matchAll(/'(gpt_image_2|nano_banana_pro|nano_banana_flash)'/g)].map(
      (m) => m[1],
    );
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((m) => m === 'gpt_image_2')).toBe(true);
  });

  it('covers the trendy, corporate and seasonal intents', () => {
    for (const intent of ['trendy', 'corporate', 'seasonal']) {
      expect(sql).toContain(`'${intent}'`);
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run src/lib/seed-presets.test.ts`  Expected: FAIL with "ENOENT ... 0003_seed_style_presets.sql" (file not created yet).

- [ ] **Step 3: Write minimal implementation** — Create `supabase/migrations/0003_seed_style_presets.sql`:
```sql
-- =====================================================================
-- 0003_seed_style_presets.sql — launch style presets (10).
-- All use gpt_image_2 (M0-verified primary). Re-runnable via slug conflict.
-- prompt_template preserves identity via the uploaded reference selfie alone
-- (gpt-image-2 has NO input_fidelity param).
-- =====================================================================

insert into public.style_presets
  (slug, name_ko, name_en, intent, prompt_template, default_model, credits_cost, sort_order)
values
  ('sns_film', 'SNS 필름 감성', 'SNS Film', 'trendy', 'Restyle the person in the reference photo as a candid 35mm film portrait: warm grain, soft natural window light, shallow depth of field with a blurred street background, casual knitwear. Preserve the person''s exact facial identity.', 'gpt_image_2', 1, 0),
  ('street_bokeh', '스트릿 보케', 'Street Bokeh', 'trendy', 'Restyle the person in the reference photo as a trendy street-style portrait at golden hour: creamy bokeh city lights, relaxed pose, modern casual outfit. Preserve the person''s exact facial identity.', 'gpt_image_2', 1, 1),
  ('y2k_pop', 'Y2K 팝', 'Y2K Pop', 'trendy', 'Restyle the person in the reference photo in a vibrant Y2K pop aesthetic: saturated color gel lighting, playful studio backdrop, glossy finish. Preserve the person''s exact facial identity.', 'gpt_image_2', 1, 2),
  ('clean_beauty', '클린 뷰티', 'Clean Beauty', 'trendy', 'Restyle the person in the reference photo as a clean beauty portrait: soft even studio lighting, minimal pastel background, dewy natural skin, gentle expression. Preserve the person''s exact facial identity.', 'gpt_image_2', 1, 3),
  ('cyber_neon', '사이버 네온', 'Cyber Neon', 'trendy', 'Restyle the person in the reference photo in a cyber neon aesthetic: moody blue-and-magenta neon rim light, dark reflective background, futuristic mood. Preserve the person''s exact facial identity.', 'gpt_image_2', 1, 4),
  ('id_photo', '증명사진', 'ID Photo', 'corporate', 'Restyle the person in the reference photo as a Korean standard ID photo: plain light-grey background, even frontal lighting, neat suit and tie, neutral expression, centered composition. Preserve the person''s exact facial identity.', 'gpt_image_2', 1, 5),
  ('pro_headshot', '프로 헤드샷', 'Pro Headshot', 'corporate', 'Restyle the person in the reference photo as a professional headshot: navy blazer, softly blurred office background, confident approachable expression, flattering key light. Preserve the person''s exact facial identity.', 'gpt_image_2', 1, 6),
  ('office_profile', '오피스 프로필', 'Office Profile', 'corporate', 'Restyle the person in the reference photo as a modern LinkedIn-style office profile: smart-casual blazer, bright bokeh workspace, natural friendly smile. Preserve the person''s exact facial identity.', 'gpt_image_2', 1, 7),
  ('winter_mood', '겨울 무드', 'Winter Mood', 'seasonal', 'Restyle the person in the reference photo in a cozy winter mood: soft snow bokeh, warm knit scarf and coat, cool blue tones with warm skin, gentle overcast light. Preserve the person''s exact facial identity.', 'gpt_image_2', 1, 8),
  ('cherry_blossom', '벚꽃 무드', 'Cherry Blossom', 'seasonal', 'Restyle the person in the reference photo in a spring cherry-blossom mood: soft pink blossom bokeh, airy pastel light, light spring outfit. Preserve the person''s exact facial identity.', 'gpt_image_2', 1, 9)
on conflict (slug) do nothing;
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run src/lib/seed-presets.test.ts`  Expected: PASS (4 tests). Integration note: apply against the linked project with `npx supabase db push` (or `supabase migration up` on a local stack); then `select count(*) from public.style_presets where is_active;` must return 10. This DB step is manual/CI (needs a live Supabase project), not part of the unit run.

- [ ] **Step 5: Commit** — `git add supabase/migrations/0003_seed_style_presets.sql src/lib/seed-presets.test.ts && git commit -m "P4: seed 10 launch style presets"`

---

### Task 4: Style preset row mapper + active-presets query
**Files:**
- Create: `src/lib/presets.ts`
- Test: `src/lib/presets.test.ts`
**Interfaces:**
- Consumes: `StylePreset` from `@/lib/types`; a `SupabaseClient` (from `@supabase/supabase-js`).
- Produces: `mapStylePresetRow(row: StylePresetRow): StylePreset` (snake_case DB row → camelCase type) and `getActiveStylePresets(supabase: SupabaseClient): Promise<StylePreset[]>` (active presets ordered by `sort_order`). `StylePresetRow` is exported for typing DB reads.

- [ ] **Step 1: Write the failing test** — Create `src/lib/presets.test.ts`:
```ts
import { describe, it, expect, vi } from 'vitest';
import { mapStylePresetRow, getActiveStylePresets, type StylePresetRow } from './presets';

const row: StylePresetRow = {
  id: 'p1',
  slug: 'sns_film',
  name_ko: 'SNS 필름 감성',
  name_en: 'SNS Film',
  intent: 'trendy',
  prompt_template: 'restyle ...',
  preview_url: null,
  default_model: 'gpt_image_2',
  credits_cost: 1,
  is_active: true,
  sort_order: 3,
};

describe('mapStylePresetRow', () => {
  it('maps snake_case DB columns to the camelCase StylePreset shape', () => {
    expect(mapStylePresetRow(row)).toEqual({
      id: 'p1',
      slug: 'sns_film',
      nameKo: 'SNS 필름 감성',
      nameEn: 'SNS Film',
      intent: 'trendy',
      promptTemplate: 'restyle ...',
      previewUrl: null,
      defaultModel: 'gpt_image_2',
      creditsCost: 1,
      isActive: true,
      sortOrder: 3,
    });
  });
});

describe('getActiveStylePresets', () => {
  it('queries active presets ordered by sort_order and maps them', async () => {
    const order = vi.fn().mockResolvedValue({ data: [row], error: null });
    const eq = vi.fn(() => ({ order }));
    const select = vi.fn(() => ({ eq }));
    const from = vi.fn(() => ({ select }));
    const supabase = { from } as unknown as Parameters<typeof getActiveStylePresets>[0];

    const presets = await getActiveStylePresets(supabase);

    expect(from).toHaveBeenCalledWith('style_presets');
    expect(eq).toHaveBeenCalledWith('is_active', true);
    expect(order).toHaveBeenCalledWith('sort_order', { ascending: true });
    expect(presets).toHaveLength(1);
    expect(presets[0].nameKo).toBe('SNS 필름 감성');
  });

  it('throws when the query errors', async () => {
    const order = vi.fn().mockResolvedValue({ data: null, error: { message: 'boom' } });
    const supabase = {
      from: () => ({ select: () => ({ eq: () => ({ order }) }) }),
    } as unknown as Parameters<typeof getActiveStylePresets>[0];
    await expect(getActiveStylePresets(supabase)).rejects.toThrow(/presets_fetch_failed/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run src/lib/presets.test.ts`  Expected: FAIL with "Failed to resolve import './presets'".

- [ ] **Step 3: Write minimal implementation** — Create `src/lib/presets.ts`:
```ts
import type { SupabaseClient } from '@supabase/supabase-js';
import type { StylePreset } from '@/lib/types';

/** Raw `public.style_presets` row shape (snake_case, as returned by PostgREST). */
export interface StylePresetRow {
  id: string;
  slug: string;
  name_ko: string;
  name_en: string | null;
  intent: string | null;
  prompt_template: string;
  preview_url: string | null;
  default_model: StylePreset['defaultModel'];
  credits_cost: number;
  is_active: boolean;
  sort_order: number;
}

export function mapStylePresetRow(row: StylePresetRow): StylePreset {
  return {
    id: row.id,
    slug: row.slug,
    nameKo: row.name_ko,
    nameEn: row.name_en,
    intent: row.intent,
    promptTemplate: row.prompt_template,
    previewUrl: row.preview_url,
    defaultModel: row.default_model,
    creditsCost: row.credits_cost,
    isActive: row.is_active,
    sortOrder: row.sort_order,
  };
}

/** Read all active presets (RLS: publicly readable when is_active), ordered for display. */
export async function getActiveStylePresets(supabase: SupabaseClient): Promise<StylePreset[]> {
  const { data, error } = await supabase
    .from('style_presets')
    .select('*')
    .eq('is_active', true)
    .order('sort_order', { ascending: true });
  if (error) throw new Error(`presets_fetch_failed: ${error.message}`);
  return (data ?? []).map((r) => mapStylePresetRow(r as StylePresetRow));
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run src/lib/presets.test.ts`  Expected: PASS (3 tests).

- [ ] **Step 5: Commit** — `git add src/lib/presets.ts src/lib/presets.test.ts && git commit -m "P4: style preset row mapper + active-presets query"`

---

### Task 5: PresetGrid — style + aspect ratio picker (client)
**Files:**
- Create: `src/components/style/PresetGrid.tsx`
- Test: `src/components/style/PresetGrid.test.tsx`
**Interfaces:**
- Consumes: `StylePreset`, `AspectRatio` from `@/lib/types`; `DEFAULTS` from `@/lib/constants`; `useRouter` from `@/i18n/routing`; `useTranslations` from `next-intl`.
- Produces: `export function PresetGrid({ presets, locale }: { presets: StylePreset[]; locale: string })` — a controlled client picker. Selecting a preset enables the continue button; on continue it navigates to `/create/upload?preset={presetId}&aspect={aspect}` (locale prefixing handled by the next-intl router). Default aspect `'1:1'`.

- [ ] **Step 1: Write the failing test** — Create `src/components/style/PresetGrid.test.tsx`:
```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { StylePreset } from '@/lib/types';
import { PresetGrid } from './PresetGrid';

const push = vi.fn();
vi.mock('@/i18n/routing', () => ({ useRouter: () => ({ push }) }));

const messages = {
  style: { presetsLabel: '스타일 프리셋', aspectLabel: '이미지 비율', continue: '다음' },
};

function makePreset(id: string, over: Partial<StylePreset> = {}): StylePreset {
  return {
    id,
    slug: id,
    nameKo: `한글-${id}`,
    nameEn: `EN-${id}`,
    intent: 'trendy',
    promptTemplate: 'p',
    previewUrl: null,
    defaultModel: 'gpt_image_2',
    creditsCost: 1,
    isActive: true,
    sortOrder: 0,
    ...over,
  };
}

function renderGrid(presets: StylePreset[], locale = 'ko') {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <PresetGrid presets={presets} locale={locale} />
    </NextIntlClientProvider>,
  );
}

describe('PresetGrid', () => {
  it('disables continue until a preset is chosen, then navigates with preset + aspect', async () => {
    const user = userEvent.setup();
    push.mockReset();
    renderGrid([makePreset('p1'), makePreset('p2')]);

    const cont = screen.getByRole('button', { name: '다음' });
    expect(cont).toBeDisabled();

    await user.click(screen.getByRole('option', { name: /한글-p1/ }));
    expect(cont).toBeEnabled();

    await user.click(screen.getByLabelText('4:5'));
    await user.click(cont);

    expect(push).toHaveBeenCalledWith('/create/upload?preset=p1&aspect=4:5');
  });

  it('shows English names when locale is en and nameEn exists', () => {
    renderGrid([makePreset('p1')], 'en');
    expect(screen.getByText('EN-p1')).toBeInTheDocument();
  });

  it('falls back to the Korean name when nameEn is null', () => {
    renderGrid([makePreset('p1', { nameEn: null })], 'en');
    expect(screen.getByText('한글-p1')).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run src/components/style/PresetGrid.test.tsx`  Expected: FAIL with "Failed to resolve import './PresetGrid'".

- [ ] **Step 3: Write minimal implementation** — Create `src/components/style/PresetGrid.tsx`:
```tsx
'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/routing';
import { DEFAULTS } from '@/lib/constants';
import type { StylePreset, AspectRatio } from '@/lib/types';

export function PresetGrid({ presets, locale }: { presets: StylePreset[]; locale: string }) {
  const t = useTranslations('style');
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [aspect, setAspect] = useState<AspectRatio>('1:1');

  function handleContinue() {
    if (!selectedId) return;
    router.push(`/create/upload?preset=${selectedId}&aspect=${aspect}`);
  }

  return (
    <section>
      <ul role="listbox" aria-label={t('presetsLabel')} className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {presets.map((p) => {
          const name = locale === 'en' && p.nameEn ? p.nameEn : p.nameKo;
          const selected = p.id === selectedId;
          return (
            <li key={p.id}>
              <button
                type="button"
                role="option"
                aria-selected={selected}
                data-selected={selected}
                onClick={() => setSelectedId(p.id)}
                className={`w-full rounded-lg border p-2 text-sm ${selected ? 'border-black ring-2 ring-black' : 'border-neutral-300'}`}
              >
                {p.previewUrl ? (
                  <img src={p.previewUrl} alt={name} className="mb-2 aspect-square w-full rounded object-cover" />
                ) : null}
                <span>{name}</span>
              </button>
            </li>
          );
        })}
      </ul>

      <fieldset className="mt-6">
        <legend className="mb-2 text-sm font-medium">{t('aspectLabel')}</legend>
        <div className="flex gap-4">
          {DEFAULTS.ASPECT_RATIOS.map((r) => (
            <label key={r} className="flex items-center gap-2">
              <input
                type="radio"
                name="aspect"
                value={r}
                checked={aspect === r}
                onChange={() => setAspect(r)}
              />
              {r}
            </label>
          ))}
        </div>
      </fieldset>

      <button
        type="button"
        onClick={handleContinue}
        disabled={!selectedId}
        className="mt-6 rounded-lg bg-black px-6 py-2 text-white disabled:opacity-40"
      >
        {t('continue')}
      </button>
    </section>
  );
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run src/components/style/PresetGrid.test.tsx`  Expected: PASS (3 tests).

- [ ] **Step 5: Commit** — `git add src/components/style/PresetGrid.tsx src/components/style/PresetGrid.test.tsx && git commit -m "P4: PresetGrid style + aspect ratio picker"`

---

### Task 6: Style step page (RSC) wiring presets → PresetGrid
**Files:**
- Create: `src/app/[locale]/create/style/page.tsx`
- Test: `src/app/[locale]/create/style/page.test.tsx`
**Interfaces:**
- Consumes: `getTranslations` from `next-intl/server`; `createClient` from `@/lib/supabase/server`; `getActiveStylePresets` from `@/lib/presets`; `PresetGrid` from `@/components/style/PresetGrid`.
- Produces: default async RSC `StylePage({ params }: { params: Promise<{ locale: string }> })` — fetches active presets server-side and renders them into `PresetGrid`.

- [ ] **Step 1: Write the failing test** — Create `src/app/[locale]/create/style/page.test.tsx`:
```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (k: string) => k,
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({}) }));

const getActiveStylePresets = vi.fn();
vi.mock('@/lib/presets', () => ({ getActiveStylePresets }));

vi.mock('@/components/style/PresetGrid', () => ({
  PresetGrid: ({ presets, locale }: { presets: unknown[]; locale: string }) => (
    <div data-testid="grid" data-locale={locale}>
      {presets.length}
    </div>
  ),
}));

import StylePage from './page';

describe('StylePage', () => {
  it('fetches active presets and passes them (with locale) to PresetGrid', async () => {
    getActiveStylePresets.mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]);
    const ui = await StylePage({ params: Promise.resolve({ locale: 'ko' }) });
    render(ui);
    const grid = screen.getByTestId('grid');
    expect(grid).toHaveTextContent('2');
    expect(grid).toHaveAttribute('data-locale', 'ko');
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run "src/app/[locale]/create/style/page.test.tsx"`  Expected: FAIL with "Failed to resolve import './page'".

- [ ] **Step 3: Write minimal implementation** — Create `src/app/[locale]/create/style/page.tsx`:
```tsx
import { getTranslations } from 'next-intl/server';
import { createClient } from '@/lib/supabase/server';
import { getActiveStylePresets } from '@/lib/presets';
import { PresetGrid } from '@/components/style/PresetGrid';

export default async function StylePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations('style');
  const supabase = await createClient();
  const presets = await getActiveStylePresets(supabase);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-bold">{t('title')}</h1>
      <p className="mt-1 text-neutral-500">{t('subtitle')}</p>
      <div className="mt-6">
        <PresetGrid presets={presets} locale={locale} />
      </div>
    </main>
  );
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run "src/app/[locale]/create/style/page.test.tsx"`  Expected: PASS (1 test).

- [ ] **Step 5: Commit** — `git add -A && git commit -m "P4: style step page wiring presets into PresetGrid"`  (Use `-A`, not an explicit `"src/app/[locale]/…"` pathspec: git interprets the `[locale]` brackets as a glob character-class and would stage nothing. The working tree only holds this task's files at this point, so `-A` is exact.)

---

### Task 7: Consent + age gate (component) and mount before upload
**Files:**
- Create: `src/components/consent/ConsentAgeGate.tsx`
- Test: `src/components/consent/ConsentAgeGate.test.tsx`
- Create: `src/components/consent/UploadGate.tsx`
- Test: `src/components/consent/UploadGate.test.tsx`
- Modify: `src/app/[locale]/create/upload/page.tsx` (gate the existing upload UI behind consent)
**Interfaces:**
- Consumes: `useTranslations` from `next-intl`.
- Produces: `export interface ConsentState { age: boolean; ownPhoto: boolean; biometric: boolean; crossBorder: boolean }`; `export function isConsentComplete(s: ConsentState): boolean`; `export function ConsentAgeGate({ onAccept }: { onAccept: () => void })` — a PIPA gate requiring 만 14세+ confirmation and three explicit consents (own-photo/rights, sensitive-biometric processing, US cross-border transfer) plus an AI-generation disclosure; the continue button is disabled until all four are checked. Also `export function UploadGate({ children }: { children: React.ReactNode })` — a client wrapper that renders the `ConsentAgeGate` and only reveals `children` (the P1 upload UI) once consent is accepted.

- [ ] **Step 1: Write the failing test** — Create `src/components/consent/ConsentAgeGate.test.tsx`:
```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { ConsentAgeGate, isConsentComplete } from './ConsentAgeGate';

const messages = {
  consent: {
    title: '동의 및 연령 확인',
    aiDisclosure: 'AI 생성 이미지 고지',
    age: '만 14세 이상입니다',
    ownPhoto: '본인 사진이며 권리가 있습니다',
    biometric: '민감정보 처리에 동의합니다',
    crossBorder: '국외 이전에 동의합니다',
    continue: '동의하고 계속',
  },
};

function renderGate(onAccept = vi.fn()) {
  render(
    <NextIntlClientProvider locale="ko" messages={messages}>
      <ConsentAgeGate onAccept={onAccept} />
    </NextIntlClientProvider>,
  );
  return onAccept;
}

describe('isConsentComplete', () => {
  it('is true only when age + all three consents are given', () => {
    expect(isConsentComplete({ age: true, ownPhoto: true, biometric: true, crossBorder: true })).toBe(true);
  });
  it('is false when any box is unchecked', () => {
    expect(isConsentComplete({ age: false, ownPhoto: true, biometric: true, crossBorder: true })).toBe(false);
    expect(isConsentComplete({ age: true, ownPhoto: true, biometric: true, crossBorder: false })).toBe(false);
  });
});

describe('ConsentAgeGate', () => {
  it('keeps continue disabled until every consent is checked, then calls onAccept', async () => {
    const user = userEvent.setup();
    const onAccept = renderGate();

    const cont = screen.getByRole('button', { name: '동의하고 계속' });
    expect(cont).toBeDisabled();

    for (const key of ['age', 'ownPhoto', 'biometric', 'crossBorder']) {
      await user.click(screen.getByTestId(`consent-${key}`));
    }
    expect(cont).toBeEnabled();

    await user.click(cont);
    expect(onAccept).toHaveBeenCalledTimes(1);
  });

  it('shows the AI-generation disclosure', () => {
    renderGate();
    expect(screen.getByText('AI 생성 이미지 고지')).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run src/components/consent/ConsentAgeGate.test.tsx`  Expected: FAIL with "Failed to resolve import './ConsentAgeGate'".

- [ ] **Step 3: Write minimal implementation** — Create `src/components/consent/ConsentAgeGate.tsx`:
```tsx
'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';

export interface ConsentState {
  age: boolean; // 만 14세 이상
  ownPhoto: boolean; // 본인 사진 / 사용 권리 보유
  biometric: boolean; // 민감정보(얼굴/생체) 처리 동의
  crossBorder: boolean; // 국외 이전(미국 OpenAI/Google) 동의
}

const CONSENT_KEYS = ['age', 'ownPhoto', 'biometric', 'crossBorder'] as const;

export function isConsentComplete(s: ConsentState): boolean {
  return s.age && s.ownPhoto && s.biometric && s.crossBorder;
}

export function ConsentAgeGate({ onAccept }: { onAccept: () => void }) {
  const t = useTranslations('consent');
  const [state, setState] = useState<ConsentState>({
    age: false,
    ownPhoto: false,
    biometric: false,
    crossBorder: false,
  });
  const complete = isConsentComplete(state);

  function toggle(key: keyof ConsentState) {
    setState((s) => ({ ...s, [key]: !s[key] }));
  }

  return (
    <div role="dialog" aria-label={t('title')} className="mx-auto max-w-md rounded-xl border p-6">
      <h2 className="text-lg font-bold">{t('title')}</h2>
      <p className="mt-2 rounded bg-neutral-100 p-3 text-sm text-neutral-600">{t('aiDisclosure')}</p>
      <div className="mt-4 space-y-3">
        {CONSENT_KEYS.map((key) => (
          <label key={key} className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              data-testid={`consent-${key}`}
              checked={state[key]}
              onChange={() => toggle(key)}
              className="mt-1"
            />
            <span>{t(key)}</span>
          </label>
        ))}
      </div>
      <button
        type="button"
        onClick={onAccept}
        disabled={!complete}
        className="mt-6 w-full rounded-lg bg-black py-2 text-white disabled:opacity-40"
      >
        {t('continue')}
      </button>
    </div>
  );
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run src/components/consent/ConsentAgeGate.test.tsx`  Expected: PASS (4 tests).

- [ ] **Step 5: Write the failing `UploadGate` test** — Create `src/components/consent/UploadGate.test.tsx`:
```tsx
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { UploadGate } from './UploadGate';

const messages = {
  consent: {
    title: '동의 및 연령 확인',
    aiDisclosure: 'AI 생성 이미지 고지',
    age: '만 14세 이상입니다',
    ownPhoto: '본인 사진이며 권리가 있습니다',
    biometric: '민감정보 처리에 동의합니다',
    crossBorder: '국외 이전에 동의합니다',
    continue: '동의하고 계속',
  },
};

function renderGate() {
  render(
    <NextIntlClientProvider locale="ko" messages={messages}>
      <UploadGate>
        <div data-testid="upload-body">UPLOAD</div>
      </UploadGate>
    </NextIntlClientProvider>,
  );
}

describe('UploadGate', () => {
  it('hides its children until the consent + age gate is accepted', async () => {
    const user = userEvent.setup();
    renderGate();

    // Gate is shown; the wrapped upload UI is not in the tree yet.
    expect(screen.queryByTestId('upload-body')).toBeNull();
    expect(screen.getByRole('dialog', { name: '동의 및 연령 확인' })).toBeInTheDocument();

    for (const key of ['age', 'ownPhoto', 'biometric', 'crossBorder']) {
      await user.click(screen.getByTestId(`consent-${key}`));
    }
    await user.click(screen.getByRole('button', { name: '동의하고 계속' }));

    // After accepting, the gate is replaced by the wrapped upload UI.
    expect(screen.getByTestId('upload-body')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
```

- [ ] **Step 6: Run test to verify it fails** — Run: `npx vitest run src/components/consent/UploadGate.test.tsx`  Expected: FAIL with "Failed to resolve import './UploadGate'".

- [ ] **Step 7: Write minimal implementation** — Create `src/components/consent/UploadGate.tsx`:
```tsx
'use client';

import { useState, type ReactNode } from 'react';
import { ConsentAgeGate } from './ConsentAgeGate';

/**
 * Client wrapper mounted around the P1 upload UI. Renders the PIPA consent +
 * age gate first and only reveals `children` (the dropzone / upload body) once
 * all consents are accepted. This is a client component so it can hold the
 * `accepted` state; the parent upload page stays a Server Component and passes
 * the (client) dropzone in as `children`.
 */
export function UploadGate({ children }: { children: ReactNode }) {
  const [accepted, setAccepted] = useState(false);
  if (!accepted) return <ConsentAgeGate onAccept={() => setAccepted(true)} />;
  return <>{children}</>;
}
```

- [ ] **Step 8: Run test to verify it passes** — Run: `npx vitest run src/components/consent/UploadGate.test.tsx`  Expected: PASS (1 test).

- [ ] **Step 9: Mount the gate before upload + commit** — In `src/app/[locale]/create/upload/page.tsx` (built in P1), import `UploadGate` and wrap the element(s) that render the P1 upload UI (the `<Dropzone />` and any "generate" CTA) with it: `<UploadGate><Dropzone … /></UploadGate>`. The P1 page can stay a Server Component — `UploadGate` is a client component receiving the (client) `Dropzone` as `children`, which is a valid RSC→client composition. Change only the JSX that mounts the dropzone; do not touch P1's data loading or the `preset`/`aspect` searchParams it already consumes. Then run the whole suite to confirm no regression: `npx vitest run` (all green). Commit: `git add -A && git commit -m "P4: PIPA consent + age gate before upload"`  (`-A` because the modified upload page lives under the glob-bracket `[locale]` segment.)

---

### Task 8: Results gallery + HD download (client)
**Files:**
- Create: `src/app/[locale]/gallery/page.tsx`
- Test: `src/app/[locale]/gallery/page.test.tsx`
**Interfaces:**
- Consumes: `createClient` from `@/lib/supabase/client` (browser, RLS SELECT-own); `getDownloadUrl` from `@/app/actions/download` (Task 2); `JOB_STATUS` from `@/lib/constants`; `GenerationJob` from `@/lib/types`; `useTranslations` from `next-intl`.
- Produces: `export interface GalleryItem { jobId: string; path: string }`; `export function flattenGalleryItems(jobs): GalleryItem[]`; default client component `GalleryPage` — lists the caller's `done`, non-preview jobs, flattens their `output_object_paths`, resolves an owner-scoped signed URL per output via `getDownloadUrl`, and renders each as a preview image + a watermark-free HD download link.

- [ ] **Step 1: Write the failing test** — Create `src/app/[locale]/gallery/page.test.tsx`:
```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

const { rowsHolder } = vi.hoisted(() => ({ rowsHolder: { current: [] as unknown[] } }));

vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            order: () => Promise.resolve({ data: rowsHolder.current, error: null }),
          }),
        }),
      }),
    }),
  }),
}));

vi.mock('@/app/actions/download', () => ({
  getDownloadUrl: vi.fn(async (p: string) => ({ ok: true, url: `https://signed/${p}` })),
}));

import GalleryPage, { flattenGalleryItems } from './page';

const messages = {
  gallery: {
    title: '내 프로필 결과',
    loading: '불러오는 중',
    empty: '결과 없음',
    resultAlt: '생성된 프로필 이미지',
    downloadHd: 'HD 다운로드',
  },
};

function renderGallery() {
  render(
    <NextIntlClientProvider locale="ko" messages={messages}>
      <GalleryPage />
    </NextIntlClientProvider>,
  );
}

describe('flattenGalleryItems', () => {
  it('flattens each job output path into a gallery item', () => {
    expect(
      flattenGalleryItems([
        { id: 'j1', outputObjectPaths: ['u1/a.png', 'u1/b.png'] },
        { id: 'j2', outputObjectPaths: ['u1/c.png'] },
      ]),
    ).toEqual([
      { jobId: 'j1', path: 'u1/a.png' },
      { jobId: 'j1', path: 'u1/b.png' },
      { jobId: 'j2', path: 'u1/c.png' },
    ]);
  });
});

describe('GalleryPage', () => {
  it('renders a signed HD download link per completed output', async () => {
    rowsHolder.current = [{ id: 'j1', output_object_paths: ['u1/a.png', 'u1/b.png'] }];
    renderGallery();
    const links = await screen.findAllByRole('link', { name: 'HD 다운로드' });
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', 'https://signed/u1/a.png');
  });

  it('shows an empty state when there are no completed jobs', async () => {
    rowsHolder.current = [];
    renderGallery();
    expect(await screen.findByText('결과 없음')).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run "src/app/[locale]/gallery/page.test.tsx"`  Expected: FAIL with "Failed to resolve import './page'".

- [ ] **Step 3: Write minimal implementation** — Create `src/app/[locale]/gallery/page.tsx`:
```tsx
'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { getDownloadUrl } from '@/app/actions/download';
import { JOB_STATUS } from '@/lib/constants';
import type { GenerationJob } from '@/lib/types';

export interface GalleryItem {
  jobId: string;
  path: string;
}

export function flattenGalleryItems(
  jobs: Pick<GenerationJob, 'id' | 'outputObjectPaths'>[],
): GalleryItem[] {
  return jobs.flatMap((j) => j.outputObjectPaths.map((path) => ({ jobId: j.id, path })));
}

interface JobRow {
  id: string;
  output_object_paths: string[];
}

export default function GalleryPage() {
  const t = useTranslations('gallery');
  const [items, setItems] = useState<GalleryItem[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      const supabase = createClient();
      const { data } = await supabase
        .from('generation_jobs')
        .select('id, output_object_paths')
        .eq('status', JOB_STATUS.DONE)
        .eq('is_preview', false)
        .order('created_at', { ascending: false });

      const rows = (data ?? []) as JobRow[];
      const flat = flattenGalleryItems(
        rows.map((r) => ({ id: r.id, outputObjectPaths: r.output_object_paths ?? [] })),
      );
      if (!active) return;
      setItems(flat);
      setLoading(false);

      const resolved: Record<string, string> = {};
      for (const item of flat) {
        const res = await getDownloadUrl(item.path);
        if (res.ok && res.url) resolved[item.path] = res.url;
      }
      if (active) setUrls(resolved);
    })();
    return () => {
      active = false;
    };
  }, []);

  if (loading) return <p className="p-8">{t('loading')}</p>;
  if (items.length === 0) return <p className="p-8">{t('empty')}</p>;

  return (
    <main className="mx-auto max-w-4xl px-4 py-8">
      <h1 className="text-2xl font-bold">{t('title')}</h1>
      <ul className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3">
        {items.map((item) => (
          <li key={item.path} className="rounded-lg border p-2">
            {urls[item.path] ? (
              <img
                src={urls[item.path]}
                alt={t('resultAlt')}
                className="aspect-square w-full rounded object-cover"
              />
            ) : (
              <span className="text-sm text-neutral-400">{t('loading')}</span>
            )}
            {urls[item.path] ? (
              <a
                href={urls[item.path]}
                download
                data-download={item.path}
                className="mt-2 block rounded bg-black py-1 text-center text-sm text-white"
              >
                {t('downloadHd')}
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </main>
  );
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run "src/app/[locale]/gallery/page.test.tsx"`  Expected: PASS (3 tests).

- [ ] **Step 5: Commit** — `git add -A && git commit -m "P4: results gallery + owner-scoped HD download"`  (`-A` because the `[locale]` brackets are a git glob character-class; an explicit bracket pathspec would match nothing.)

---

### Task 9: Localized pricing / credit-pack UI (RSC)
**Files:**
- Create: `src/app/[locale]/pricing/page.tsx`
- Test: `src/app/[locale]/pricing/page.test.tsx`
**Interfaces:**
- Consumes: `getTranslations` from `next-intl/server`; `Link` from `@/i18n/routing`.
- Produces: `export interface CreditPack { id: string; credits: number; priceKrw: number }`; `export const CREDIT_PACKS: CreditPack[]` (3 packs: starter/popular/pro); `export function formatPackPrice(locale: string, priceKrw: number): string` (KRW `Intl.NumberFormat`, no fraction digits); default async RSC `PricingPage` rendering one card per pack with localized name, price, credit count, and a link to `/billing`.

- [ ] **Step 1: Write the failing test** — Create `src/app/[locale]/pricing/page.test.tsx`:
```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (k: string, v?: { count?: number }) =>
    v?.count != null ? `${v.count} credits` : k,
}));
vi.mock('@/i18n/routing', () => ({
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

import PricingPage, { CREDIT_PACKS, formatPackPrice } from './page';

describe('formatPackPrice', () => {
  it('formats KRW with a won symbol and thousands separators', () => {
    expect(formatPackPrice('ko', 3300)).toContain('3,300');
    expect(formatPackPrice('ko', 3300)).toContain('₩');
    expect(formatPackPrice('en', 14900)).toContain('14,900');
  });
});

describe('PricingPage', () => {
  it('renders one card per credit pack with a localized price', async () => {
    const ui = await PricingPage({ params: Promise.resolve({ locale: 'ko' }) });
    render(ui);
    expect(screen.getAllByRole('listitem')).toHaveLength(CREDIT_PACKS.length);
    expect(screen.getByText(formatPackPrice('ko', CREDIT_PACKS[0].priceKrw))).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'buy' })).toHaveLength(CREDIT_PACKS.length);
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run "src/app/[locale]/pricing/page.test.tsx"`  Expected: FAIL with "Failed to resolve import './page'".

- [ ] **Step 3: Write minimal implementation** — Create `src/app/[locale]/pricing/page.tsx`:
```tsx
import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/routing';

export interface CreditPack {
  id: string;
  credits: number;
  priceKrw: number; // won (KRW is integer-valued)
}

/** Launch credit packs. Prices are KRW won; owner confirms final table pre-launch. */
export const CREDIT_PACKS: CreditPack[] = [
  { id: 'starter', credits: 5, priceKrw: 3300 },
  { id: 'popular', credits: 12, priceKrw: 6600 },
  { id: 'pro', credits: 30, priceKrw: 14900 },
];

export function formatPackPrice(locale: string, priceKrw: number): string {
  return new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'ko-KR', {
    style: 'currency',
    currency: 'KRW',
    maximumFractionDigits: 0,
  }).format(priceKrw);
}

export default async function PricingPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations('pricing');

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-bold">{t('title')}</h1>
      <p className="mt-1 text-neutral-500">{t('subtitle')}</p>
      <ul className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {CREDIT_PACKS.map((pack) => (
          <li key={pack.id} data-pack={pack.id} className="rounded-xl border p-5 text-center">
            <h2 className="font-semibold">{t(`packs.${pack.id}.name`)}</h2>
            <p data-price className="mt-2 text-xl font-bold">
              {formatPackPrice(locale, pack.priceKrw)}
            </p>
            <p className="mt-1 text-sm text-neutral-500">{t('creditsLabel', { count: pack.credits })}</p>
            <Link
              href="/billing"
              className="mt-4 block rounded-lg bg-black py-2 text-sm text-white"
            >
              {t('buy')}
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-6 text-xs text-neutral-400">{t('aiDisclosure')}</p>
    </main>
  );
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run "src/app/[locale]/pricing/page.test.tsx"`  Expected: PASS (2 tests).

- [ ] **Step 5: Commit** — `git add -A && git commit -m "P4: localized pricing / credit-pack UI"`  (`-A` because the `[locale]` brackets are a git glob character-class; an explicit bracket pathspec would match nothing.)

---

### Task 10: i18n polish — P4 message namespaces + ko/en key parity
**Files:**
- Modify: `messages/ko.json` (add `style`, `consent`, `gallery`, `pricing` namespaces)
- Modify: `messages/en.json` (mirror namespaces)
- Test: `messages/i18n-parity.test.ts`
**Interfaces:**
- Consumes: all translation keys referenced in Tasks 5–9 (`style.*`, `consent.*`, `gallery.*`, `pricing.*`).
- Produces: complete ko/en message sets for every P4 UI string, with a test enforcing identical key sets across the two locale files.

- [ ] **Step 1: Write the failing test** — Create `messages/i18n-parity.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import ko from './ko.json';
import en from './en.json';

function keys(obj: unknown, prefix = ''): string[] {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [prefix.replace(/\.$/, '')];
  return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) =>
    v && typeof v === 'object' && !Array.isArray(v) ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`],
  );
}

describe('i18n message parity', () => {
  it('ko and en expose identical key sets', () => {
    expect(new Set(keys(ko))).toEqual(new Set(keys(en)));
  });

  it('includes every P4 namespace', () => {
    const koKeys = new Set(keys(ko));
    for (const key of [
      'style.title',
      'style.continue',
      'consent.title',
      'consent.crossBorder',
      'gallery.downloadHd',
      'pricing.packs.starter.name',
      'pricing.creditsLabel',
    ]) {
      expect(koKeys.has(key)).toBe(true);
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npx vitest run messages/i18n-parity.test.ts`  Expected: FAIL — either the second assertion fails ("expected false to be true" for missing P4 keys) or the parity assertion fails once one file is edited before the other.

- [ ] **Step 3: Write minimal implementation** — Merge these four namespaces into the **root object** of each file (preserve all existing P0 keys). Add to `messages/ko.json`:
```json
"style": {
  "title": "스타일 선택",
  "subtitle": "원하는 분위기의 프리셋과 이미지 비율을 골라주세요",
  "presetsLabel": "스타일 프리셋",
  "aspectLabel": "이미지 비율",
  "continue": "다음"
},
"consent": {
  "title": "동의 및 연령 확인",
  "aiDisclosure": "생성된 이미지는 AI로 제작되며, 일부 모델은 제거할 수 없는 워터마크(SynthID)를 포함합니다.",
  "age": "만 14세 이상입니다",
  "ownPhoto": "본인 사진이며 사용할 권리가 있습니다",
  "biometric": "얼굴 등 민감정보 처리에 동의합니다",
  "crossBorder": "이미지 처리를 위한 국외 이전(미국)에 동의합니다",
  "continue": "동의하고 계속"
},
"gallery": {
  "title": "내 프로필 결과",
  "loading": "불러오는 중...",
  "empty": "아직 생성된 결과가 없습니다",
  "resultAlt": "생성된 프로필 이미지",
  "downloadHd": "HD 다운로드"
},
"pricing": {
  "title": "크레딧 가격",
  "subtitle": "필요한 만큼 선불 크레딧을 구매하세요",
  "creditsLabel": "{count}크레딧",
  "buy": "구매하기",
  "aiDisclosure": "모든 결과물은 AI 생성 이미지입니다.",
  "packs": {
    "starter": { "name": "스타터" },
    "popular": { "name": "인기" },
    "pro": { "name": "프로" }
  }
}
```
  Add the mirror to `messages/en.json`:
```json
"style": {
  "title": "Choose a style",
  "subtitle": "Pick a preset and an image ratio",
  "presetsLabel": "Style presets",
  "aspectLabel": "Image ratio",
  "continue": "Next"
},
"consent": {
  "title": "Consent & age check",
  "aiDisclosure": "Generated images are AI-made; some models embed a non-removable watermark (SynthID).",
  "age": "I am 14 or older",
  "ownPhoto": "This is my own photo and I have the right to use it",
  "biometric": "I consent to processing of sensitive data such as my face",
  "crossBorder": "I consent to cross-border transfer (US) for image processing",
  "continue": "Agree & continue"
},
"gallery": {
  "title": "My profile results",
  "loading": "Loading...",
  "empty": "No results yet",
  "resultAlt": "Generated profile image",
  "downloadHd": "Download HD"
},
"pricing": {
  "title": "Credit pricing",
  "subtitle": "Buy prepaid credits as you need them",
  "creditsLabel": "{count} credits",
  "buy": "Buy",
  "aiDisclosure": "All outputs are AI-generated images.",
  "packs": {
    "starter": { "name": "Starter" },
    "popular": { "name": "Popular" },
    "pro": { "name": "Pro" }
  }
}
```
  (If either file is not already valid JSON after the merge, fix trailing-comma placement — these blocks are object entries and must be comma-separated from siblings.)

- [ ] **Step 4: Run test to verify it passes** — Run: `npx vitest run messages/i18n-parity.test.ts`  Expected: PASS (2 tests). Then run the full suite to confirm the whole milestone is green: `npx vitest run`  Expected: PASS (all P4 tests).

- [ ] **Step 5: Commit** — `git add messages/ko.json messages/en.json messages/i18n-parity.test.ts && git commit -m "P4: ko/en message namespaces + key-parity test"`

---

## Milestone completion check

After Task 10, run `npx vitest run` (all green) and `npm run build` (compiles). Manual end-to-end verification against a live Supabase project (needs P0–P3 deployed):
1. Apply `0003` (`npx supabase db push`); confirm 10 active presets.
2. Log in → visit `/ko/create/style` → pick a preset + `4:5` → continue lands on `/ko/create/upload?preset=…&aspect=4:5`.
3. Upload page shows the consent + age gate first; the dropzone appears only after all four boxes are checked.
4. Complete a generation (P2), then `/ko/gallery` lists the done job's outputs and each `HD 다운로드` link opens a signed URL for an object under your own `{uid}/` prefix (another user's path returns `forbidden`).
5. `/ko/pricing` shows ₩ prices; `/en/pricing` shows the English labels — both from the same packs.

## Explicitly deferred (not in P4)
- **Actual credit-pack checkout** from the pricing page is P3's `billing` page + `checkout` action; the pricing UI only links to `/billing`. No new payment logic here.
- **Retention-limit enforcement / auto-deletion** of biometric uploads (PIPA retention) — the gate captures consent and discloses retention, but scheduled deletion (pg_cron / storage lifecycle) is P5 hardening, not P4.
- **Preview vs HD distinction in the gallery**: the gallery lists only `is_preview = false`, `done` jobs (HD, watermark-free). Watermarked preview display is P2's `ProgressPanel`, not repeated here.
- **Nano Banana** presets: all seeds use `gpt_image_2` (M0 primary); Nano Banana remains deferred pending Google billing.
