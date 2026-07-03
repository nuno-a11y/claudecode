# P1 — Upload & Storage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A logged-in user uploads 10–15 selfies via server-action-issued signed upload URLs into the private `user-uploads/{uid}/` bucket, with an in-flow quality check that rejects non-frontal / low-light / multi-face images, and Storage RLS that prevents any user from reading another user's objects.

**Architecture:** The upload page (RSC, auth-gated) renders a minimal PIPA consent/age gate that unlocks a client `Dropzone`. Per file, the Dropzone runs a browser-side quality check (`FaceDetector` + canvas luminance) → on pass, calls the `issueUploadUrl` server action (which authenticates via `getClaims()` and mints a signed upload URL through the secret-key admin client into `user-uploads/{uid}/{uuid}.ext`) → uploads directly to Storage via `uploadToSignedUrl`. Signed upload URLs bypass RLS but the server owns the path, so the `{uid}` prefix is enforced server-side; separate Storage RLS policies (`(storage.foldername(name))[1] = auth.uid()::text`) enforce read isolation between users. Count (10–15) is gated client-side and re-validated by a `validateSelfieBatch` server action.

**Tech Stack:** Next.js 16.2.x (App Router, Node runtime), React 19.2.x, Tailwind v4, zod v4, TypeScript 5, `@supabase/ssr` + `@supabase/supabase-js`, vitest + @testing-library/react + jsdom (added by this milestone), Supabase Storage (2 private buckets), local Supabase CLI for the RLS integration test.

## Global Constraints
- Framework floors: Next.js 16.2.x (App Router, Turbopack, Node runtime for server code), React 19.2.x, Tailwind v4, zod v4, TypeScript 5.
- If the Vercel AI SDK is used it MUST be v7 (ai@7 + @ai-sdk/gateway; fallbacks @ai-sdk/openai, @google/genai) — but the primary generation path is the OpenAI SDK images.edit directly. (N/A to P1; no generation here.)
- Supabase auth: asymmetric JWT + new key format sb_publishable_* (client) / sb_secret_* (server); secret keys are server-only, NEVER NEXT_PUBLIC_; use getClaims()/getUser(), never trust getSession() for authz.
- @supabase/ssr cookies MUST use the getAll/setAll interface (never get/set/remove); three clients — browser, server, middleware.
- Money integrity: ALL credit/job/order writes happen server-side with the sb_secret_ key; RLS grants SELECT own only; clients have NO INSERT/UPDATE/DELETE on credits_ledger, generation_jobs, orders, or profiles; balance truth = append-only credits_ledger, profiles.credit_balance is a trigger-maintained cache. (N/A to P1; no money writes here.)
- No inline generation — always queue + async worker; after()/waitUntil are forbidden (no retry); dispatch is atomic (ledger debit + job insert in one transaction) then queue publish with idempotency key = job_id. (N/A to P1.)
- gpt-image-2 has NO input_fidelity param (M0: returns 400) — never send it; identity preserved by the reference image alone. (N/A to P1.)
- Latency: gpt-image-2 edit ~75-172s/image; batches MUST parallel fan-out, previews MUST use quality:'low', completed images stream as they finish; worker maxDuration 300s (800s Pro); batch scaled to ~12 images. (N/A to P1.)
- PayApp webhook MUST respond HTTP 200 with body 'SUCCESS'; grant idempotent on mul_no (provider_payment_id UNIQUE); PAYAPP_USERID/LINKKEY/LINKVAL server-only; NEVER grant credits from returnurl — only from the verified feedback webhook. (N/A to P1.)
- i18n: ko is the default locale, en available, structure i18n-ready (next-intl); Korea-first copy.
- Privacy (PIPA): uploaded faces = sensitive biometric data — explicit consent, age gate, retention limit, cross-border (OpenAI/Google US) transfer consent; AI-generated disclosure on all outputs; Gemini SynthID non-removable.
- Pin Supabase + Vercel to APAC region.
- Payment = 페이앱/PayApp behind a PaymentProvider adapter (PortOne is a future second adapter). (N/A to P1.)
- Buckets user-uploads and generated are both PRIVATE with Storage RLS scoped by {uid}=auth.uid().

## Dependencies consumed from P0 (assumed complete)
These modules/exports are produced by P0. P1 imports them; it does not redefine them.
- `@/lib/supabase/server` → `export function createClient(): Promise<SupabaseClient>` — cookie-bound server client (getAll/setAll), used for `auth.getClaims()`.
- `@/lib/supabase/admin` → `export function createAdminClient(): SupabaseClient` — secret-key (`SUPABASE_SECRET_KEY`) client that bypasses RLS.
- `@/lib/supabase/client` → `export function createClient(): SupabaseClient` — browser client (publishable key).
- `@/lib/env` → validated env accessor (throws on missing/misplaced secrets).
- `@/lib/constants` → canonical constants (already contains `BUCKET`, `ROUTE`, `DEFAULTS`, etc.). P1 **modifies** it to add `UPLOAD`, `QUALITY`, `QUALITY_REJECTION`.
- `@/lib/types` → canonical shared types (imported, never redefined). P1 adds only quality-specific types local to `@/lib/quality-check`.
- `src/middleware.ts` (P0) already refreshes the session and protects `/[locale]/create/**`. P1 server actions additionally re-check `getClaims()`.
- `src/i18n/routing.ts`, `messages/ko.json`, `messages/en.json` exist (P0). P1 adds an `upload` namespace to the message files.

## What P1 explicitly DEFERS (not silent)
- **Full ConsentAgeGate + persisted consent record + age verification** → P4 (`src/components/consent/ConsentAgeGate.tsx` is finalized there). P1 ships a **minimal blocking gate** at that same path so the spec requirement "consent/age gate shown before upload" is met in-flow; P4 extends it to persist the consent event and add real age verification.
- **Signed download server action / gallery download** (`src/lib/download.ts`, `src/app/actions/download.ts`) → P4. P1 adds `createSignedDownload` in `src/lib/storage.ts` (unit-tested in `tests/lib/storage.test.ts`, reused by P4's download action) but does NOT build a download UI.
- **Replacing the browser `FaceDetector` heuristic with a bundled WASM face model** → P5 hardening. P1 uses the Chromium Shape Detection API and, where unavailable, surfaces an `unsupported_browser` rejection (Korea is Chrome/Edge-dominant).
- **AI generation / preview** → P2. No model calls in P1.

---

### Task 1: Test harness + upload/quality constants
**Files:**
- Modify: `package.json` (devDependencies + scripts)
- Create: `vitest.config.ts`
- Create: `tests/setup.ts`
- Create: `tests/stubs/server-only.ts`
- Modify: `src/lib/constants.ts` (append `UPLOAD`, `QUALITY`, `QUALITY_REJECTION`)
- Test: `tests/lib/constants.test.ts`

**Interfaces:**
- Consumes: existing `@/lib/constants` exports (`BUCKET`, etc.).
- Produces: `UPLOAD`, `QUALITY`, `QUALITY_REJECTION` const objects; a working `npm test` (vitest) with `@`→`src` and `server-only`→stub aliases and jsdom env.

- [ ] **Step 1: Write the failing test** — create `tests/lib/constants.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { UPLOAD, QUALITY, QUALITY_REJECTION, BUCKET } from '@/lib/constants';

describe('P1 constants', () => {
  it('enforces the 10–15 selfie batch window', () => {
    expect(UPLOAD.MIN_SELFIES).toBe(10);
    expect(UPLOAD.MAX_SELFIES).toBe(15);
  });
  it('only allows jpeg/png/webp uploads within the size cap', () => {
    expect(UPLOAD.ALLOWED_CONTENT_TYPES).toEqual(['image/jpeg', 'image/png', 'image/webp']);
    expect(UPLOAD.MAX_FILE_BYTES).toBe(15 * 1024 * 1024);
  });
  it('exposes quality thresholds and rejection reasons', () => {
    expect(QUALITY.REQUIRED_FACE_COUNT).toBe(1);
    expect(QUALITY.MIN_BRIGHTNESS).toBeGreaterThan(0);
    expect(QUALITY.MIN_FRONTAL_SCORE).toBeGreaterThan(0);
    expect(QUALITY_REJECTION.NO_FACE).toBe('no_face');
    expect(QUALITY_REJECTION.MULTI_FACE).toBe('multi_face');
  });
  it('targets the private user-uploads bucket', () => {
    expect(BUCKET.USER_UPLOADS).toBe('user-uploads');
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npm i -D vitest@^3 @vitejs/plugin-react@^5 jsdom@^25 @testing-library/react@^16 @testing-library/user-event@^14 @testing-library/jest-dom@^6 && npm test` — Expected: FAIL — vitest resolves but the test errors with "does not provide an export named 'UPLOAD'" (constants not added yet).

- [ ] **Step 3: Write minimal implementation** —
  1. In `package.json` add scripts: `"test": "vitest run"`, `"test:watch": "vitest"`.
  2. Create `vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      'server-only': path.resolve(__dirname, './tests/stubs/server-only.ts'),
    },
  },
});
```
  3. Create `tests/setup.ts`:
```ts
import '@testing-library/jest-dom/vitest';
```
  4. Create `tests/stubs/server-only.ts`:
```ts
// Stub for the `server-only` guard so server modules can be imported under vitest.
export {};
```
  5. Append to `src/lib/constants.ts`:
```ts
// ----- Upload / selfie batch (P1) -----
export const UPLOAD = {
  MIN_SELFIES: 10,
  MAX_SELFIES: 15,
  MAX_FILE_BYTES: 15 * 1024 * 1024, // 15 MB per selfie
  ALLOWED_CONTENT_TYPES: ['image/jpeg', 'image/png', 'image/webp'] as const,
  SIGNED_URL_DOWNLOAD_TTL_SEC: 60 * 10, // 10 minutes
} as const;

// ----- Selfie quality thresholds (P1; src/lib/quality-check.ts) -----
export const QUALITY = {
  REQUIRED_FACE_COUNT: 1,
  MIN_BRIGHTNESS: 0.2,   // mean relative luminance 0..1; below = low-light
  MAX_BRIGHTNESS: 0.94,  // above = blown-out / overexposed
  MIN_FRONTAL_SCORE: 0.6, // 0..1; below = non-frontal / turned head
} as const;

// Rejection reason codes surfaced to the UI (map to i18n keys under `upload.reject.*`).
export const QUALITY_REJECTION = {
  NO_FACE: 'no_face',
  MULTI_FACE: 'multi_face',
  LOW_LIGHT: 'low_light',
  OVEREXPOSED: 'overexposed',
  NOT_FRONTAL: 'not_frontal',
  UNSUPPORTED: 'unsupported_browser',
} as const;

// File-level extension mapping for allowed content types.
export const CONTENT_TYPE_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npm test` — Expected: PASS (4 tests green).

- [ ] **Step 5: Commit** — `git add package.json package-lock.json vitest.config.ts tests/setup.ts tests/stubs/server-only.ts src/lib/constants.ts tests/lib/constants.test.ts && git commit -m "P1: test harness (vitest+jsdom) and upload/quality constants"`

---

### Task 2: Selfie quality decision function (pure)
**Files:**
- Create: `src/lib/quality-check.ts`
- Test: `tests/lib/quality-check.test.ts`

**Interfaces:**
- Consumes: `QUALITY`, `QUALITY_REJECTION` from `@/lib/constants`.
- Produces:
  - `export interface SelfieMetrics { faceCount: number; brightness: number; frontalScore: number }`
  - `export type QualityReason = (typeof QUALITY_REJECTION)[keyof typeof QUALITY_REJECTION]`
  - `export interface QualityResult { ok: boolean; reasons: QualityReason[] }`
  - `export function evaluateSelfieQuality(m: SelfieMetrics): QualityResult`

- [ ] **Step 1: Write the failing test** — create `tests/lib/quality-check.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { evaluateSelfieQuality } from '@/lib/quality-check';

const good = { faceCount: 1, brightness: 0.55, frontalScore: 0.9 };

describe('evaluateSelfieQuality', () => {
  it('accepts a single, well-lit, frontal face', () => {
    expect(evaluateSelfieQuality(good)).toEqual({ ok: true, reasons: [] });
  });
  it('rejects when no face is detected', () => {
    const r = evaluateSelfieQuality({ ...good, faceCount: 0 });
    expect(r.ok).toBe(false);
    expect(r.reasons).toContain('no_face');
  });
  it('rejects when multiple faces are detected', () => {
    const r = evaluateSelfieQuality({ ...good, faceCount: 3 });
    expect(r.reasons).toContain('multi_face');
  });
  it('rejects low-light images', () => {
    const r = evaluateSelfieQuality({ ...good, brightness: 0.1 });
    expect(r.reasons).toContain('low_light');
  });
  it('rejects overexposed images', () => {
    const r = evaluateSelfieQuality({ ...good, brightness: 0.99 });
    expect(r.reasons).toContain('overexposed');
  });
  it('rejects non-frontal faces (only when exactly one face)', () => {
    const r = evaluateSelfieQuality({ ...good, frontalScore: 0.2 });
    expect(r.reasons).toContain('not_frontal');
  });
  it('does not add a frontal reason when the real problem is multi-face', () => {
    const r = evaluateSelfieQuality({ faceCount: 2, brightness: 0.5, frontalScore: 0.1 });
    expect(r.reasons).toContain('multi_face');
    expect(r.reasons).not.toContain('not_frontal');
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npm test -- quality-check` — Expected: FAIL — "Cannot find module '@/lib/quality-check'".

- [ ] **Step 3: Write minimal implementation** — create `src/lib/quality-check.ts`:
```ts
import { QUALITY, QUALITY_REJECTION } from '@/lib/constants';

/** Metrics extracted from a single selfie by the browser-side detector. */
export interface SelfieMetrics {
  faceCount: number;
  brightness: number;   // mean relative luminance, 0..1
  frontalScore: number; // 0..1, 1 = perfectly frontal
}

export type QualityReason = (typeof QUALITY_REJECTION)[keyof typeof QUALITY_REJECTION];

export interface QualityResult {
  ok: boolean;
  reasons: QualityReason[];
}

/**
 * Pure, deterministic quality decision. All I/O (decode, face detection) is done
 * upstream and passed in as SelfieMetrics so this stays trivially unit-testable.
 */
export function evaluateSelfieQuality(m: SelfieMetrics): QualityResult {
  const reasons: QualityReason[] = [];

  if (m.faceCount <= 0) {
    reasons.push(QUALITY_REJECTION.NO_FACE);
  } else if (m.faceCount > QUALITY.REQUIRED_FACE_COUNT) {
    reasons.push(QUALITY_REJECTION.MULTI_FACE);
  }

  if (m.brightness < QUALITY.MIN_BRIGHTNESS) {
    reasons.push(QUALITY_REJECTION.LOW_LIGHT);
  } else if (m.brightness > QUALITY.MAX_BRIGHTNESS) {
    reasons.push(QUALITY_REJECTION.OVEREXPOSED);
  }

  // Frontal-ness is only meaningful for exactly one detected face.
  if (m.faceCount === QUALITY.REQUIRED_FACE_COUNT && m.frontalScore < QUALITY.MIN_FRONTAL_SCORE) {
    reasons.push(QUALITY_REJECTION.NOT_FRONTAL);
  }

  return { ok: reasons.length === 0, reasons };
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npm test -- quality-check` — Expected: PASS (7 tests).

- [ ] **Step 5: Commit** — `git add src/lib/quality-check.ts tests/lib/quality-check.test.ts && git commit -m "P1: pure selfie quality decision function"`

---

### Task 3: Browser selfie metrics extractor
**Files:**
- Create: `src/lib/quality-metrics.ts`
- Test: `tests/lib/quality-metrics.test.ts`

**Interfaces:**
- Consumes: `SelfieMetrics` from `@/lib/quality-check`.
- Produces:
  - `export function isQualityCheckSupported(): boolean`
  - `export async function extractSelfieMetrics(file: File): Promise<SelfieMetrics>` (throws `Error('quality_check_unsupported')` when the Shape Detection API is unavailable).

- [ ] **Step 1: Write the failing test** — create `tests/lib/quality-metrics.test.ts`:
```ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { extractSelfieMetrics, isQualityCheckSupported } from '@/lib/quality-metrics';

// --- Fakes for the browser image + detection APIs (absent in jsdom) ---
function installBrowserFakes(opts: { faces: any[]; grey: number }) {
  (globalThis as any).createImageBitmap = vi.fn(async () => ({ width: 100, height: 100 }));
  (globalThis as any).OffscreenCanvas = class {
    constructor(public width: number, public height: number) {}
    getContext() {
      const px = opts.grey; // 0..255 grey value written to every pixel
      const len = this.width * this.height * 4;
      const data = new Uint8ClampedArray(len);
      for (let i = 0; i < len; i += 4) {
        data[i] = px; data[i + 1] = px; data[i + 2] = px; data[i + 3] = 255;
      }
      return {
        drawImage: () => {},
        getImageData: () => ({ data }),
      };
    }
  };
  (globalThis as any).FaceDetector = class {
    async detect() { return opts.faces; }
  };
}

function clearBrowserFakes() {
  delete (globalThis as any).createImageBitmap;
  delete (globalThis as any).OffscreenCanvas;
  delete (globalThis as any).FaceDetector;
}

const frontalFace = {
  boundingBox: { x: 20, y: 20, width: 60, height: 70 },
  landmarks: [
    { type: 'eye', locations: [{ x: 40, y: 40 }] },
    { type: 'eye', locations: [{ x: 60, y: 40 }] },
    { type: 'nose', locations: [{ x: 50, y: 55 }] },
  ],
};

const fakeFile = new File([new Uint8Array([1, 2, 3])], 'selfie.jpg', { type: 'image/jpeg' });

afterEach(() => { clearBrowserFakes(); vi.restoreAllMocks(); });

describe('isQualityCheckSupported', () => {
  it('is false when FaceDetector is missing', () => {
    clearBrowserFakes();
    expect(isQualityCheckSupported()).toBe(false);
  });
  it('is true when FaceDetector exists', () => {
    installBrowserFakes({ faces: [], grey: 128 });
    expect(isQualityCheckSupported()).toBe(true);
  });
});

describe('extractSelfieMetrics', () => {
  it('throws when unsupported', async () => {
    clearBrowserFakes();
    await expect(extractSelfieMetrics(fakeFile)).rejects.toThrow('quality_check_unsupported');
  });

  it('reports one face, mid brightness (~0.5) and a high frontal score', async () => {
    installBrowserFakes({ faces: [frontalFace], grey: 128 });
    const m = await extractSelfieMetrics(fakeFile);
    expect(m.faceCount).toBe(1);
    expect(m.brightness).toBeCloseTo(128 / 255, 2);
    expect(m.frontalScore).toBeGreaterThan(0.6);
  });

  it('reports a low frontal score for a turned head (tilted eyes + off-centre nose)', async () => {
    const turned = {
      boundingBox: { x: 20, y: 20, width: 60, height: 70 },
      landmarks: [
        { type: 'eye', locations: [{ x: 40, y: 40 }] },
        { type: 'eye', locations: [{ x: 60, y: 58 }] },
        { type: 'nose', locations: [{ x: 78, y: 55 }] },
      ],
    };
    installBrowserFakes({ faces: [turned], grey: 128 });
    const m = await extractSelfieMetrics(fakeFile);
    expect(m.frontalScore).toBeLessThan(0.6);
  });

  it('counts multiple faces', async () => {
    installBrowserFakes({ faces: [frontalFace, frontalFace], grey: 128 });
    const m = await extractSelfieMetrics(fakeFile);
    expect(m.faceCount).toBe(2);
    expect(m.frontalScore).toBe(0); // frontal not computed for multi-face
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npm test -- quality-metrics` — Expected: FAIL — "Cannot find module '@/lib/quality-metrics'".

- [ ] **Step 3: Write minimal implementation** — create `src/lib/quality-metrics.ts`:
```ts
import type { SelfieMetrics } from '@/lib/quality-check';

// Minimal structural shapes for the Chromium Shape Detection API (not in lib.dom).
interface Landmark { type: string; locations: { x: number; y: number }[] }
interface DetectedFace {
  boundingBox: { x: number; y: number; width: number; height: number };
  landmarks?: Landmark[];
}

export function isQualityCheckSupported(): boolean {
  return typeof (globalThis as unknown as { FaceDetector?: unknown }).FaceDetector === 'function';
}

async function fileToBitmap(file: File): Promise<ImageBitmap> {
  return await createImageBitmap(file);
}

/** Mean relative luminance (0..1) sampled from a 64×64 downscale. */
function sampleBrightness(bitmap: ImageBitmap): number {
  const w = 64;
  const h = 64;
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
  ctx.drawImage(bitmap, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  let sum = 0;
  const pixels = w * h;
  for (let i = 0; i < data.length; i += 4) {
    sum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
  }
  return sum / pixels;
}

/**
 * Frontal score (0..1) from eye/nose landmark geometry: level eyes + a nose
 * centred between them ⇒ ~1. Falls back to a coarse bounding-box aspect-ratio
 * proxy when landmarks are unavailable (some FaceDetector implementations).
 */
function frontalScore(face: DetectedFace): number {
  const eyes = (face.landmarks ?? []).filter((l) => l.type === 'eye');
  const nose = (face.landmarks ?? []).find((l) => l.type === 'nose');
  if (eyes.length < 2 || !nose) {
    const ratio = face.boundingBox.width / Math.max(1, face.boundingBox.height);
    // Frontal faces sit ~0.7–0.95 w/h; turned faces get narrower.
    return Math.max(0, Math.min(1, (ratio - 0.5) / 0.4));
  }
  const a = eyes[0].locations[0];
  const b = eyes[1].locations[0];
  const n = nose.locations[0];
  const eyeDist = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const eyeLevel = Math.abs(b.y - a.y) / eyeDist;         // 0 = perfectly level
  const midX = (a.x + b.x) / 2;
  const noseOffset = Math.abs(n.x - midX) / eyeDist;      // 0 = centred
  return Math.max(0, Math.min(1, 1 - (1.5 * eyeLevel + 1.5 * noseOffset)));
}

export async function extractSelfieMetrics(file: File): Promise<SelfieMetrics> {
  if (!isQualityCheckSupported()) {
    throw new Error('quality_check_unsupported');
  }
  const bitmap = await fileToBitmap(file);
  const brightness = sampleBrightness(bitmap);

  const DetectorCtor = (globalThis as unknown as {
    FaceDetector: new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => {
      detect(source: ImageBitmap): Promise<DetectedFace[]>;
    };
  }).FaceDetector;

  const detector = new DetectorCtor({ fastMode: false, maxDetectedFaces: 5 });
  const faces = await detector.detect(bitmap);
  const faceCount = faces.length;
  const front = faceCount === 1 ? frontalScore(faces[0]) : 0;

  return { faceCount, brightness, frontalScore: front };
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npm test -- quality-metrics` — Expected: PASS (6 tests).

- [ ] **Step 5: Commit** — `git add src/lib/quality-metrics.ts tests/lib/quality-metrics.test.ts && git commit -m "P1: browser selfie metrics extractor (FaceDetector + luminance)"`

---

### Task 4: Storage signed-URL helpers
**Files:**
- Create: `src/lib/storage.ts`
- Test: `tests/lib/storage.test.ts`

**Interfaces:**
- Consumes: `createAdminClient` from `@/lib/supabase/admin`; `BUCKET`, `UPLOAD` from `@/lib/constants`.
- Produces:
  - `export interface SignedUpload { path: string; signedUrl: string; token: string }`
  - `export async function createSignedUpload(bucket: string, objectPath: string): Promise<SignedUpload>`
  - `export async function createSignedDownload(bucket: string, objectPath: string, expiresIn?: number): Promise<string>`

- [ ] **Step 1: Write the failing test** — create `tests/lib/storage.test.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const from = vi.fn();
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ storage: { from } }),
}));

import { createSignedUpload, createSignedDownload } from '@/lib/storage';

beforeEach(() => { from.mockReset(); });

describe('createSignedUpload', () => {
  it('returns path/signedUrl/token for the given object path', async () => {
    const createSignedUploadUrl = vi.fn(async () => ({
      data: { path: 'uid-1/abc.jpg', signedUrl: 'https://s/upload?token=t', token: 't' },
      error: null,
    }));
    from.mockReturnValue({ createSignedUploadUrl });
    const res = await createSignedUpload('user-uploads', 'uid-1/abc.jpg');
    expect(from).toHaveBeenCalledWith('user-uploads');
    expect(createSignedUploadUrl).toHaveBeenCalledWith('uid-1/abc.jpg');
    expect(res).toEqual({ path: 'uid-1/abc.jpg', signedUrl: 'https://s/upload?token=t', token: 't' });
  });

  it('throws when Supabase returns an error', async () => {
    from.mockReturnValue({
      createSignedUploadUrl: vi.fn(async () => ({ data: null, error: { message: 'boom' } })),
    });
    await expect(createSignedUpload('user-uploads', 'uid-1/x.jpg')).rejects.toThrow('signed_upload_failed: boom');
  });
});

describe('createSignedDownload', () => {
  it('returns a signed url with the default TTL', async () => {
    const createSignedUrl = vi.fn(async () => ({ data: { signedUrl: 'https://s/dl' }, error: null }));
    from.mockReturnValue({ createSignedUrl });
    const url = await createSignedDownload('generated', 'uid-1/out.png');
    expect(createSignedUrl).toHaveBeenCalledWith('uid-1/out.png', 600);
    expect(url).toBe('https://s/dl');
  });

  it('throws when Supabase returns an error', async () => {
    from.mockReturnValue({
      createSignedUrl: vi.fn(async () => ({ data: null, error: { message: 'nope' } })),
    });
    await expect(createSignedDownload('generated', 'uid-1/out.png')).rejects.toThrow('signed_download_failed: nope');
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npm test -- storage` — Expected: FAIL — "Cannot find module '@/lib/storage'".

- [ ] **Step 3: Write minimal implementation** — create `src/lib/storage.ts`:
```ts
import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';
import { UPLOAD } from '@/lib/constants';

export interface SignedUpload {
  path: string;
  signedUrl: string;
  token: string;
}

/**
 * Mint a signed upload URL for a specific object path using the secret-key admin
 * client. The signed URL bypasses Storage RLS, so the CALLER must have already
 * derived `objectPath` from the authenticated user's id ({uid}/…) — never from
 * client-supplied paths.
 */
export async function createSignedUpload(bucket: string, objectPath: string): Promise<SignedUpload> {
  const admin = createAdminClient();
  const { data, error } = await admin.storage.from(bucket).createSignedUploadUrl(objectPath);
  if (error || !data) {
    throw new Error(`signed_upload_failed: ${error?.message ?? 'no data'}`);
  }
  return { path: data.path, signedUrl: data.signedUrl, token: data.token };
}

/** Mint a short-lived signed download URL for an owner object (server-side). */
export async function createSignedDownload(
  bucket: string,
  objectPath: string,
  expiresIn: number = UPLOAD.SIGNED_URL_DOWNLOAD_TTL_SEC,
): Promise<string> {
  const admin = createAdminClient();
  const { data, error } = await admin.storage.from(bucket).createSignedUrl(objectPath, expiresIn);
  if (error || !data) {
    throw new Error(`signed_download_failed: ${error?.message ?? 'no data'}`);
  }
  return data.signedUrl;
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npm test -- storage` — Expected: PASS (4 tests).

- [ ] **Step 5: Commit** — `git add src/lib/storage.ts tests/lib/storage.test.ts && git commit -m "P1: Storage signed upload/download helpers (admin client)"`

---

### Task 5: Upload server actions (`issueUploadUrl`, `validateSelfieBatch`)
**Files:**
- Create: `src/app/actions/upload.ts`
- Test: `tests/actions/upload.test.ts`

**Interfaces:**
- Consumes: `createClient` from `@/lib/supabase/server` (`auth.getClaims()`); `createSignedUpload` from `@/lib/storage`; `BUCKET`, `UPLOAD`, `CONTENT_TYPE_EXT` from `@/lib/constants`.
- Produces:
  - `export interface IssueUploadResult { path: string; signedUrl: string; token: string }`
  - `export async function issueUploadUrl(input: { contentType: string; size: number }): Promise<IssueUploadResult>`
  - `export async function validateSelfieBatch(input: { paths: string[] }): Promise<{ ok: true; paths: string[] }>`

- [ ] **Step 1: Write the failing test** — create `tests/actions/upload.test.ts`:
```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const getClaims = vi.fn();
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getClaims } }),
}));
const createSignedUpload = vi.fn();
vi.mock('@/lib/storage', () => ({ createSignedUpload }));

import { issueUploadUrl, validateSelfieBatch } from '@/app/actions/upload';

beforeEach(() => {
  getClaims.mockReset();
  createSignedUpload.mockReset();
  getClaims.mockResolvedValue({ data: { claims: { sub: 'uid-1' } }, error: null });
  createSignedUpload.mockResolvedValue({ path: 'uid-1/x.jpg', signedUrl: 'https://s', token: 't' });
});

describe('issueUploadUrl', () => {
  it('mints a signed upload into user-uploads/{uid}/ with a uuid + correct ext', async () => {
    const res = await issueUploadUrl({ contentType: 'image/png', size: 1000 });
    expect(res.token).toBe('t');
    const [bucket, objectPath] = createSignedUpload.mock.calls[0];
    expect(bucket).toBe('user-uploads');
    expect(objectPath).toMatch(/^uid-1\/[0-9a-f-]{36}\.png$/);
  });

  it('rejects a disallowed content type', async () => {
    await expect(issueUploadUrl({ contentType: 'image/gif', size: 1000 })).rejects.toThrow();
    expect(createSignedUpload).not.toHaveBeenCalled();
  });

  it('rejects a file over the size cap', async () => {
    await expect(issueUploadUrl({ contentType: 'image/jpeg', size: 20 * 1024 * 1024 })).rejects.toThrow();
  });

  it('rejects an unauthenticated caller', async () => {
    getClaims.mockResolvedValue({ data: { claims: null }, error: null });
    await expect(issueUploadUrl({ contentType: 'image/jpeg', size: 1000 })).rejects.toThrow('unauthorized');
  });
});

describe('validateSelfieBatch', () => {
  const paths10 = Array.from({ length: 10 }, (_, i) => `uid-1/f${i}.jpg`);

  it('accepts a 10-file batch owned by the caller', async () => {
    const res = await validateSelfieBatch({ paths: paths10 });
    expect(res).toEqual({ ok: true, paths: paths10 });
  });

  it('rejects fewer than 10', async () => {
    await expect(validateSelfieBatch({ paths: paths10.slice(0, 9) })).rejects.toThrow();
  });

  it('rejects more than 15', async () => {
    const paths16 = Array.from({ length: 16 }, (_, i) => `uid-1/f${i}.jpg`);
    await expect(validateSelfieBatch({ paths: paths16 })).rejects.toThrow();
  });

  it("rejects paths outside the caller's own folder", async () => {
    const bad = [...paths10.slice(0, 9), 'uid-2/steal.jpg'];
    await expect(validateSelfieBatch({ paths: bad })).rejects.toThrow('path_ownership_violation');
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npm test -- actions/upload` — Expected: FAIL — "Cannot find module '@/app/actions/upload'".

- [ ] **Step 3: Write minimal implementation** — create `src/app/actions/upload.ts`:
```ts
'use server';

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createSignedUpload } from '@/lib/storage';
import { BUCKET, UPLOAD, CONTENT_TYPE_EXT } from '@/lib/constants';

const IssueSchema = z.object({
  contentType: z.enum(UPLOAD.ALLOWED_CONTENT_TYPES),
  size: z.number().int().positive().max(UPLOAD.MAX_FILE_BYTES),
});

const BatchSchema = z.object({
  paths: z.array(z.string().min(1)).min(UPLOAD.MIN_SELFIES).max(UPLOAD.MAX_SELFIES),
});

export interface IssueUploadResult {
  path: string;
  signedUrl: string;
  token: string;
}

async function requireUid(): Promise<string> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const uid = data?.claims?.sub as string | undefined;
  if (!uid) throw new Error('unauthorized');
  return uid;
}

/**
 * Issue a signed upload URL into user-uploads/{uid}/{uuid}.{ext}.
 * `input` is deliberately typed loosely (string/number) because this is an
 * untrusted server-action boundary — arbitrary client payloads must typecheck
 * at the call site and be narrowed/rejected at runtime by `IssueSchema.parse`.
 */
export async function issueUploadUrl(input: { contentType: string; size: number }): Promise<IssueUploadResult> {
  const { contentType, size } = IssueSchema.parse(input);
  void size; // validated only; the byte cap is enforced above
  const uid = await requireUid();
  const objectPath = `${uid}/${crypto.randomUUID()}.${CONTENT_TYPE_EXT[contentType]}`;
  return await createSignedUpload(BUCKET.USER_UPLOADS, objectPath);
}

/**
 * Server-side re-validation of a completed selfie batch: enforces the 10–15 count
 * window and that every object path lives under the caller's own {uid}/ folder
 * (defence-in-depth; the generate step in P2 consumes these paths).
 */
export async function validateSelfieBatch(
  input: { paths: string[] },
): Promise<{ ok: true; paths: string[] }> {
  const { paths } = BatchSchema.parse(input);
  const uid = await requireUid();
  const prefix = `${uid}/`;
  if (!paths.every((p) => p.startsWith(prefix))) {
    throw new Error('path_ownership_violation');
  }
  return { ok: true, paths };
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npm test -- actions/upload` — Expected: PASS (8 tests).

- [ ] **Step 5: Commit** — `git add src/app/actions/upload.ts tests/actions/upload.test.ts && git commit -m "P1: upload server actions (issueUploadUrl + validateSelfieBatch)"`

---

### Task 6: Storage buckets migration + RLS (isolation between users)
**Files:**
- Create: `supabase/migrations/0002_storage_buckets.sql`
- Test: `tests/integration/storage-rls.test.ts`

**Interfaces:**
- Consumes: local Supabase stack (`supabase start` + `supabase db reset`); anon + service-role keys from `supabase status`.
- Produces: private `user-uploads` + `generated` buckets and Storage RLS policies scoped by `(storage.foldername(name))[1] = auth.uid()::text`.

> **Test environment:** this is the milestone's cross-user isolation proof and requires the **local Supabase stack (Docker)**. It is gated on `process.env.SUPABASE_URL` so `npm test` stays green without Docker. Run it explicitly (Step 2/4 commands). The three env vars come from `supabase status`.

- [ ] **Step 1: Write the failing test** — create `tests/integration/storage-rls.test.ts`:
```ts
import { describe, it, expect, beforeAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const URL = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Only runs against a local Supabase stack (Docker). Skipped otherwise.
const runIf = URL && ANON && SERVICE ? describe : describe.skip;

async function makeUser(admin: SupabaseClient, email: string) {
  const { data, error } = await admin.auth.admin.createUser({
    email, password: 'Passw0rd!123', email_confirm: true,
  });
  if (error) throw error;
  const anonClient = createClient(URL!, ANON!);
  const { error: signInErr } = await anonClient.auth.signInWithPassword({ email, password: 'Passw0rd!123' });
  if (signInErr) throw signInErr;
  return { id: data.user!.id, client: anonClient };
}

runIf('Storage RLS on user-uploads', () => {
  let admin: SupabaseClient;
  let a: { id: string; client: SupabaseClient };
  let b: { id: string; client: SupabaseClient };

  beforeAll(async () => {
    admin = createClient(URL!, SERVICE!);
    const stamp = Date.now();
    a = await makeUser(admin, `a_${stamp}@test.local`);
    b = await makeUser(admin, `b_${stamp}@test.local`);
  }, 30_000);

  it('lets a user write into their own folder (insert policy)', async () => {
    const { error } = await a.client.storage
      .from('user-uploads')
      .upload(`${a.id}/selfie.txt`, new Blob(['hi']), { contentType: 'text/plain' });
    expect(error).toBeNull();
  });

  it("forbids a second user from downloading another user's object (select policy)", async () => {
    const { data, error } = await b.client.storage
      .from('user-uploads')
      .download(`${a.id}/selfie.txt`);
    // RLS denial surfaces as an error / null data, never the bytes.
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });

  it("forbids a second user from writing into another user's folder", async () => {
    const { error } = await b.client.storage
      .from('user-uploads')
      .upload(`${a.id}/evil.txt`, new Blob(['x']), { contentType: 'text/plain' });
    expect(error).not.toBeNull();
  });

  it('lets the owner download their own object', async () => {
    const { data, error } = await a.client.storage
      .from('user-uploads')
      .download(`${a.id}/selfie.txt`);
    expect(error).toBeNull();
    expect(data).not.toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run:
```
supabase start
supabase db reset            # applies 0001 (P0) only — 0002 does not exist yet → buckets/policies missing
export SUPABASE_URL=http://127.0.0.1:54321
export SUPABASE_ANON_KEY="$(supabase status -o env | grep ANON_KEY | cut -d= -f2 | tr -d '\"')"
export SUPABASE_SERVICE_ROLE_KEY="$(supabase status -o env | grep SERVICE_ROLE_KEY | cut -d= -f2 | tr -d '\"')"
npm test -- storage-rls
```
Expected: FAIL — the owner-write test errors ("Bucket not found") because `user-uploads` and its policies don't exist yet. (On Windows PowerShell use `$env:SUPABASE_URL='...'` assignments instead of `export`.)

- [ ] **Step 3: Write minimal implementation** — create `supabase/migrations/0002_storage_buckets.sql`:
```sql
-- =====================================================================
-- 0002_storage_buckets.sql — private user-uploads + generated buckets
-- with Storage RLS scoped by the first path segment ({uid} = auth.uid()).
-- Object paths are always `{uid}/{uuid}.{ext}`, so foldername(name)[1] = uid.
-- Signed upload URLs (minted server-side via the secret key) bypass RLS;
-- these policies govern direct client access and cross-user reads.
-- =====================================================================

insert into storage.buckets (id, name, public)
values
  ('user-uploads', 'user-uploads', false),
  ('generated',    'generated',    false)
on conflict (id) do nothing;

-- RLS is already enabled on storage.objects by Supabase.

-- ---------- user-uploads: owner has full control of own folder ----------
create policy "user_uploads_select_own" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'user-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "user_uploads_insert_own" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'user-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "user_uploads_update_own" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'user-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'user-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "user_uploads_delete_own" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'user-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- ---------- generated: owner may READ own folder only ----------
-- Writes to `generated` are server-side (secret key bypasses RLS); no client
-- INSERT/UPDATE/DELETE policy ⇒ RLS denies all client writes here.
create policy "generated_select_own" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'generated'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
```

- [ ] **Step 4: Run test to verify it passes** — Run:
```
supabase db reset            # now applies 0001 + 0002
npm test -- storage-rls
```
Expected: PASS (4 tests) — owner can write/read own folder; second user is denied read and write of another user's object.

- [ ] **Step 5: Commit** — `git add supabase/migrations/0002_storage_buckets.sql tests/integration/storage-rls.test.ts && git commit -m "P1: private storage buckets + per-{uid} Storage RLS"`

---

### Task 7: `Dropzone` client component (per-file quality + progress + signed upload)
**Files:**
- Create: `src/components/upload/Dropzone.tsx`
- Test: `tests/components/Dropzone.test.tsx`

**Interfaces:**
- Consumes: `extractSelfieMetrics`, `isQualityCheckSupported` from `@/lib/quality-metrics`; `evaluateSelfieQuality` + `QualityReason` from `@/lib/quality-check`; `issueUploadUrl` from `@/app/actions/upload`; `createClient` from `@/lib/supabase/client`; `BUCKET`, `UPLOAD`, `QUALITY_REJECTION` from `@/lib/constants`.
- Produces:
  - `export interface UploadedSelfie { path: string; fileName: string }`
  - `export interface DropzoneProps { onChange: (accepted: UploadedSelfie[]) => void }`
  - `export function Dropzone(props: DropzoneProps): JSX.Element`

- [ ] **Step 1: Write the failing test** — create `tests/components/Dropzone.test.tsx`:
```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/lib/quality-metrics', () => ({
  isQualityCheckSupported: () => true,
  extractSelfieMetrics: vi.fn(),
}));
vi.mock('@/app/actions/upload', () => ({ issueUploadUrl: vi.fn() }));
const uploadToSignedUrl = vi.fn();
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({ storage: { from: () => ({ uploadToSignedUrl }) } }),
}));

import { Dropzone } from '@/components/upload/Dropzone';
import { extractSelfieMetrics } from '@/lib/quality-metrics';
import { issueUploadUrl } from '@/app/actions/upload';

const good = { faceCount: 1, brightness: 0.5, frontalScore: 0.9 };
const multi = { faceCount: 2, brightness: 0.5, frontalScore: 0 };

function jpeg(name: string) {
  return new File([new Uint8Array([1, 2, 3])], name, { type: 'image/jpeg' });
}

beforeEach(() => {
  vi.mocked(extractSelfieMetrics).mockReset();
  vi.mocked(issueUploadUrl).mockReset();
  uploadToSignedUrl.mockReset();
  vi.mocked(issueUploadUrl).mockResolvedValue({ path: 'uid-1/a.jpg', signedUrl: 'https://s', token: 't' });
  uploadToSignedUrl.mockResolvedValue({ data: { path: 'uid-1/a.jpg' }, error: null });
});

describe('Dropzone', () => {
  it('uploads a passing selfie and reports it via onChange', async () => {
    vi.mocked(extractSelfieMetrics).mockResolvedValue(good);
    const onChange = vi.fn();
    render(<Dropzone onChange={onChange} />);
    await userEvent.upload(screen.getByTestId('file-input'), jpeg('ok.jpg'));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([{ path: 'uid-1/a.jpg', fileName: 'ok.jpg' }]));
    expect(issueUploadUrl).toHaveBeenCalledTimes(1);
    expect(uploadToSignedUrl).toHaveBeenCalledTimes(1);
  });

  it('rejects a multi-face selfie in flow and never uploads it', async () => {
    vi.mocked(extractSelfieMetrics).mockResolvedValue(multi);
    const onChange = vi.fn();
    render(<Dropzone onChange={onChange} />);
    await userEvent.upload(screen.getByTestId('file-input'), jpeg('bad.jpg'));
    await waitFor(() => expect(screen.getByTestId('reject-bad.jpg')).toHaveTextContent('multi_face'));
    expect(issueUploadUrl).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith([]); // nothing accepted
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npm test -- Dropzone` — Expected: FAIL — "Cannot find module '@/components/upload/Dropzone'".

- [ ] **Step 3: Write minimal implementation** — create `src/components/upload/Dropzone.tsx`:
```tsx
'use client';

import { useCallback, useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { issueUploadUrl } from '@/app/actions/upload';
import { extractSelfieMetrics, isQualityCheckSupported } from '@/lib/quality-metrics';
import { evaluateSelfieQuality, type QualityReason } from '@/lib/quality-check';
import { BUCKET, UPLOAD, QUALITY_REJECTION } from '@/lib/constants';

export interface UploadedSelfie {
  path: string;
  fileName: string;
}

export interface DropzoneProps {
  onChange: (accepted: UploadedSelfie[]) => void;
}

type ItemStatus = 'checking' | 'uploading' | 'done' | 'rejected' | 'error';

interface Item {
  fileName: string;
  status: ItemStatus;
  progress: number; // 0..100
  reasons?: QualityReason[];
  path?: string;
}

export function Dropzone({ onChange }: DropzoneProps) {
  const [items, setItems] = useState<Item[]>([]);

  // Report accepted (fully-uploaded) selfies to the parent whenever items change.
  // Emitting from an effect — not from inside the setItems updater — keeps the
  // updater pure (safe under React 19 StrictMode double-invocation) and avoids
  // React's "cannot update a component while rendering a different one" error
  // that firing the parent's onChange during Dropzone's render would cause.
  useEffect(() => {
    const accepted = items
      .filter((i) => i.status === 'done' && i.path)
      .map((i) => ({ path: i.path as string, fileName: i.fileName }));
    onChange(accepted);
  }, [items, onChange]);

  const patch = useCallback((fileName: string, changes: Partial<Item>) => {
    setItems((prev) => prev.map((i) => (i.fileName === fileName ? { ...i, ...changes } : i)));
  }, []);

  const handleFiles = useCallback(
    async (files: File[]) => {
      const supabase = createClient();
      const supported = isQualityCheckSupported();

      // Seed rows so progress renders immediately.
      setItems((prev) => {
        const seeded = [
          ...prev,
          ...files.map<Item>((f) => ({ fileName: f.name, status: 'checking', progress: 0 })),
        ];
        return seeded;
      });

      for (const file of files) {
        // Basic guards before any work.
        if (!UPLOAD.ALLOWED_CONTENT_TYPES.includes(file.type as (typeof UPLOAD.ALLOWED_CONTENT_TYPES)[number])) {
          patch(file.name, { status: 'rejected', reasons: [QUALITY_REJECTION.UNSUPPORTED] });
          continue;
        }
        if (file.size > UPLOAD.MAX_FILE_BYTES) {
          patch(file.name, { status: 'error' });
          continue;
        }

        // In-flow quality check.
        if (!supported) {
          patch(file.name, { status: 'rejected', reasons: [QUALITY_REJECTION.UNSUPPORTED] });
          continue;
        }
        try {
          const metrics = await extractSelfieMetrics(file);
          const result = evaluateSelfieQuality(metrics);
          if (!result.ok) {
            patch(file.name, { status: 'rejected', reasons: result.reasons });
            continue;
          }
        } catch {
          patch(file.name, { status: 'rejected', reasons: [QUALITY_REJECTION.UNSUPPORTED] });
          continue;
        }

        // Passed quality → mint signed URL and upload directly to Storage.
        try {
          patch(file.name, { status: 'uploading', progress: 10 });
          const { path, token } = await issueUploadUrl({ contentType: file.type, size: file.size });
          const { error } = await supabase.storage
            .from(BUCKET.USER_UPLOADS)
            .uploadToSignedUrl(path, token, file);
          if (error) {
            patch(file.name, { status: 'error', progress: 0 });
            continue;
          }
          patch(file.name, { status: 'done', progress: 100, path });
        } catch {
          patch(file.name, { status: 'error', progress: 0 });
        }
      }
    },
    [patch],
  );

  return (
    <div>
      <label
        htmlFor="selfie-input"
        className="block cursor-pointer rounded-xl border-2 border-dashed border-neutral-300 p-8 text-center"
      >
        <span className="text-sm text-neutral-600">셀카를 여기에 끌어다 놓거나 클릭해서 선택하세요</span>
        <input
          id="selfie-input"
          data-testid="file-input"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          className="sr-only"
          onChange={(e) => handleFiles(Array.from(e.target.files ?? []))}
        />
      </label>

      <ul className="mt-4 space-y-2">
        {items.map((item) => (
          <li key={item.fileName} className="flex items-center justify-between gap-3 text-sm">
            <span className="truncate">{item.fileName}</span>
            {item.status === 'rejected' ? (
              <span data-testid={`reject-${item.fileName}`} className="text-red-600">
                {(item.reasons ?? []).join(', ')}
              </span>
            ) : item.status === 'error' ? (
              <span className="text-red-600">업로드 실패</span>
            ) : item.status === 'done' ? (
              <span className="text-green-600">완료</span>
            ) : (
              <span className="text-neutral-500">
                {item.status === 'checking' ? '검사 중…' : `${item.progress}%`}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npm test -- Dropzone` — Expected: PASS (2 tests).

- [ ] **Step 5: Commit** — `git add src/components/upload/Dropzone.tsx tests/components/Dropzone.test.tsx && git commit -m "P1: Dropzone client component (in-flow quality + signed upload + progress)"`

---

### Task 8: Consent/age gate + upload page (wire-up)
**Files:**
- Create: `src/components/consent/ConsentAgeGate.tsx` (minimal P1 version; P4 extends)
- Create: `src/components/upload/UploadFlow.tsx` (client flow: holds accepted selfies, 10–15 count gate, Continue)
- Create: `src/app/[locale]/create/upload/page.tsx`
- Modify: `messages/ko.json`, `messages/en.json` (add `upload` namespace)
- Test: `tests/components/ConsentAgeGate.test.tsx`

**Interfaces:**
- Consumes: `Dropzone`, `UploadedSelfie` from `@/components/upload/Dropzone`; `validateSelfieBatch` from `@/app/actions/upload`; `UPLOAD` from `@/lib/constants`; `createClient` from `@/lib/supabase/server` (page-level auth gate); `ROUTE`/routing from P0.
- Produces:
  - `export interface ConsentAgeGateProps { children: React.ReactNode }`
  - `export function ConsentAgeGate(props: ConsentAgeGateProps): JSX.Element` — renders children only after all consent boxes are checked.
  - Upload page (RSC) at `/[locale]/create/upload` that redirects unauthenticated users to login and renders the gate → Dropzone → count-gated Continue.

- [ ] **Step 1: Write the failing test** — create `tests/components/ConsentAgeGate.test.tsx`:
```tsx
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConsentAgeGate } from '@/components/consent/ConsentAgeGate';

describe('ConsentAgeGate', () => {
  it('hides children until all three consents are checked, then reveals them', async () => {
    render(
      <ConsentAgeGate>
        <div data-testid="protected">업로드 영역</div>
      </ConsentAgeGate>,
    );
    expect(screen.queryByTestId('protected')).toBeNull();

    await userEvent.click(screen.getByTestId('consent-own-photo'));
    await userEvent.click(screen.getByTestId('consent-age'));
    // Still hidden — cross-border transfer consent not yet given.
    expect(screen.queryByTestId('protected')).toBeNull();

    await userEvent.click(screen.getByTestId('consent-transfer'));
    expect(screen.getByTestId('protected')).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify it fails** — Run: `npm test -- ConsentAgeGate` — Expected: FAIL — "Cannot find module '@/components/consent/ConsentAgeGate'".

- [ ] **Step 3: Write minimal implementation** —
  1. Create `src/components/consent/ConsentAgeGate.tsx`:
```tsx
'use client';

import { useState, type ReactNode } from 'react';

export interface ConsentAgeGateProps {
  children: ReactNode;
}

/**
 * P1-minimal PIPA consent + age gate shown BEFORE any selfie (biometric) upload.
 * Requires three explicit consents: (1) own photo / rights, (2) age ≥ 14,
 * (3) cross-border (US OpenAI/Google) transfer. Children (the uploader) render
 * only once all three are checked.
 *
 * DEFERRED to P4: persisting the consent event (who/when/policy version) and
 * real age verification. This component only gates the in-flow UI here.
 */
export function ConsentAgeGate({ children }: ConsentAgeGateProps) {
  const [ownPhoto, setOwnPhoto] = useState(false);
  const [age, setAge] = useState(false);
  const [transfer, setTransfer] = useState(false);
  const allGiven = ownPhoto && age && transfer;

  return (
    <div>
      {!allGiven && (
        <fieldset className="space-y-3 rounded-xl border border-neutral-300 p-5">
          <legend className="px-1 text-sm font-medium">업로드 전 동의</legend>
          <label className="flex items-start gap-2 text-sm">
            <input
              data-testid="consent-own-photo"
              type="checkbox"
              checked={ownPhoto}
              onChange={(e) => setOwnPhoto(e.target.checked)}
            />
            <span>본인 사진이며 사용 권리가 있음을 확인합니다.</span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              data-testid="consent-age"
              type="checkbox"
              checked={age}
              onChange={(e) => setAge(e.target.checked)}
            />
            <span>만 14세 이상입니다.</span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              data-testid="consent-transfer"
              type="checkbox"
              checked={transfer}
              onChange={(e) => setTransfer(e.target.checked)}
            />
            <span>이미지 생성을 위해 얼굴 정보가 미국(OpenAI/Google)으로 국외 이전됨에 동의합니다.</span>
          </label>
        </fieldset>
      )}
      {allGiven && children}
    </div>
  );
}
```
  2. Create the client wrapper + page. Create `src/app/[locale]/create/upload/page.tsx`:
```tsx
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { ConsentAgeGate } from '@/components/consent/ConsentAgeGate';
import { UploadFlow } from '@/components/upload/UploadFlow';

export default async function UploadPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) {
    redirect(`/${locale}/login`);
  }

  return (
    <main className="mx-auto max-w-xl px-4 py-10">
      <h1 className="mb-6 text-xl font-semibold">셀카 업로드 (10~15장)</h1>
      <ConsentAgeGate>
        <UploadFlow locale={locale} />
      </ConsentAgeGate>
    </main>
  );
}
```
  3. Create the client flow that holds accepted selfies, enforces the 10–15 gate, and advances. Create `src/components/upload/UploadFlow.tsx`:
```tsx
'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Dropzone, type UploadedSelfie } from '@/components/upload/Dropzone';
import { validateSelfieBatch } from '@/app/actions/upload';
import { UPLOAD } from '@/lib/constants';

export function UploadFlow({ locale }: { locale: string }) {
  const router = useRouter();
  const [accepted, setAccepted] = useState<UploadedSelfie[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const count = accepted.length;
  const withinRange = count >= UPLOAD.MIN_SELFIES && count <= UPLOAD.MAX_SELFIES;

  async function onContinue() {
    setBusy(true);
    setError(null);
    try {
      await validateSelfieBatch({ paths: accepted.map((a) => a.path) });
      // Selfie paths are carried forward via query for the P2 style/generate step.
      const q = new URLSearchParams();
      accepted.forEach((a) => q.append('src', a.path));
      router.push(`/${locale}/create/style?${q.toString()}`);
    } catch {
      setError('업로드를 다시 확인해주세요.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <Dropzone onChange={setAccepted} />
      <p className="text-sm text-neutral-600">
        업로드 완료: {count} / {UPLOAD.MIN_SELFIES}~{UPLOAD.MAX_SELFIES}장
      </p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <button
        type="button"
        disabled={!withinRange || busy}
        onClick={onContinue}
        className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
      >
        {busy ? '확인 중…' : '다음 단계로'}
      </button>
    </div>
  );
}
```
  4. Add an `upload` namespace to `messages/ko.json` (merge into the existing JSON object):
```json
"upload": {
  "title": "셀카 업로드",
  "hint": "셀카를 여기에 끌어다 놓거나 클릭해서 선택하세요",
  "continue": "다음 단계로",
  "reject": {
    "no_face": "얼굴이 감지되지 않았어요",
    "multi_face": "여러 명이 감지됐어요. 혼자 나온 사진을 올려주세요",
    "low_light": "너무 어두워요",
    "overexposed": "너무 밝아요",
    "not_frontal": "정면 사진을 올려주세요",
    "unsupported_browser": "이 브라우저에서는 품질 검사가 지원되지 않아요 (Chrome/Edge 권장)"
  }
}
```
  5. Add the mirror `upload` namespace to `messages/en.json`:
```json
"upload": {
  "title": "Upload selfies",
  "hint": "Drag selfies here or click to choose",
  "continue": "Continue",
  "reject": {
    "no_face": "No face detected",
    "multi_face": "Multiple faces detected — please upload a solo photo",
    "low_light": "Too dark",
    "overexposed": "Too bright",
    "not_frontal": "Please upload a front-facing photo",
    "unsupported_browser": "Quality check isn't supported in this browser (Chrome/Edge recommended)"
  }
}
```

- [ ] **Step 4: Run test to verify it passes** — Run: `npm test -- ConsentAgeGate` — Expected: PASS (1 test). Then `npx tsc --noEmit` — Expected: no type errors across the new files.

- [ ] **Step 5: Commit** — `git add src/components/consent/ConsentAgeGate.tsx src/app/[locale]/create/upload/page.tsx src/components/upload/UploadFlow.tsx messages/ko.json messages/en.json tests/components/ConsentAgeGate.test.tsx && git commit -m "P1: consent/age gate + upload page wiring (count-gated batch)"`

---

## Final verification (run before declaring P1 done)
- [ ] `npm test` — all non-integration suites green (Tasks 1–5, 7, 8).
- [ ] With local Supabase running (`supabase start` + `supabase db reset` applying 0001+0002) and the three env vars exported, `npm test -- storage-rls` — cross-user isolation green (Task 6).
- [ ] `npx tsc --noEmit` — clean.
- [ ] `npm run build` — production build green.
- [ ] Manual smoke (Chrome/Edge): log in → `/ko/create/upload` → all three consents → upload a batch; confirm a deliberately dark / multi-face / turned-head image is rejected in flow with a reason, 10–15 good selfies enable "다음 단계로", and objects land under `user-uploads/{uid}/` in the Supabase dashboard.

## Deliverable check (task ↔ requirement)
- "Logged-in user uploads 10–15 selfies via server-action-issued signed URLs into `user-uploads/{uid}/`" → Tasks 4, 5, 7, 8 (auth gate + `issueUploadUrl` + `uploadToSignedUrl` + count gate).
- "non-frontal / low-light / multi-face images are rejected in flow" → Tasks 2, 3, 7 (`evaluateSelfieQuality` + browser extractor + Dropzone).
- "a second user cannot read another user's objects (Storage RLS scoped by {uid}=auth.uid())" → Task 6 (migration + integration test proving denial).
