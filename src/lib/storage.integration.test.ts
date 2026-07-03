/**
 * Storage RLS integration tests — cross-user isolation on the private
 * `user-uploads` and `generated` buckets created by
 * `supabase/migrations/0002_storage_buckets.sql`.
 *
 * The task brief targeted a LOCAL `supabase start` stack (`SUPABASE_URL` /
 * `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` from `supabase status`),
 * but Docker is not available here. Consistent with the existing
 * `src/lib/supabase/rls.integration.test.ts`, this suite instead targets the
 * linked CLOUD project via credentials from `.env.local` (gitignored) and is
 * `describe.skip`ped whenever those creds are absent, so `npm test` stays
 * green without secrets.
 *
 * IMPORTANT: at the time this file is written, migration 0002 has NOT yet
 * been applied to the cloud project (no `supabase db push` access in this
 * environment). Every test below will therefore FAIL with "Bucket not
 * found" until the controller applies 0002 — that is expected. The suite is
 * written to be correct-by-construction and prove isolation once applied.
 *
 * Isolation & cleanup: two users are created via the admin client with
 * unique `crypto.randomUUID()` emails; `afterAll` removes every storage
 * object this suite wrote (bucket removal does NOT cascade from user
 * deletion, unlike the DB rows in rls.integration.test.ts which cascade via
 * FK) and then deletes both auth users — best-effort, so a mid-run failure
 * never leaves the shared project dirty.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { BUCKET } from '@/lib/constants';

// --- Resolve Supabase credentials -------------------------------------------
// vitest/Vite does NOT auto-load `.env.local`, so parse it into a module-local
// object (mirrors src/lib/supabase/rls.integration.test.ts). Read from that
// object directly (never via dotted `process.env.X` access, which Vite
// statically inlines to undefined at transform time), with a real runtime
// `process.env[k]` lookup as an override for CI.
function parseEnvLocal(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    // this file: src/lib/ -> repo root is two levels up.
    const envPath = fileURLToPath(new URL('../../.env.local', import.meta.url));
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

// Skip cleanly when creds are absent so CI without secrets — and this repo
// checkout before 0002 is applied — stays green.
const suite = hasCreds ? describe : describe.skip;

function adminClient(): SupabaseClient {
  return createClient(SUPABASE_URL, SECRET, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function anonClient(): SupabaseClient {
  // Publishable key => Storage RLS is ENFORCED (acts as the authenticated
  // client, once signed in) rather than bypassed.
  return createClient(SUPABASE_URL, PUBLISHABLE, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

suite('Storage RLS (live cloud Supabase) — user-uploads + generated isolation', () => {
  let admin: SupabaseClient;
  let a: { id: string; client: SupabaseClient };
  let b: { id: string; client: SupabaseClient };

  // Track every object this suite writes (directly or via admin) so afterAll
  // can remove them regardless of which assertions passed/failed.
  const writtenObjects: Array<{ bucket: string; path: string }> = [];

  async function makeUser(): Promise<{ id: string; client: SupabaseClient }> {
    const email = `storage_rls_${randomUUID()}@example.com`;
    const password = `Pw_${randomUUID()}`;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (error) throw error;
    const client = anonClient();
    const { error: signInErr } = await client.auth.signInWithPassword({ email, password });
    if (signInErr) throw signInErr;
    return { id: data.user!.id, client };
  }

  beforeAll(async () => {
    admin = adminClient();
    a = await makeUser();
    b = await makeUser();
  }, 30_000);

  afterAll(async () => {
    if (!hasCreds) return;
    // Storage object removal does not cascade from auth.users deletion —
    // clean up objects first, then the users, both best-effort so one
    // failure never blocks cleanup of the rest.
    for (const { bucket, path } of writtenObjects) {
      try {
        await admin.storage.from(bucket).remove([path]);
      } catch {
        // best-effort
      }
    }
    for (const id of [a?.id, b?.id]) {
      if (!id) continue;
      try {
        await admin.auth.admin.deleteUser(id);
      } catch {
        // best-effort
      }
    }
  });

  describe(`${BUCKET.USER_UPLOADS}: owner-only read/write via {uid}/ prefix`, () => {
    const aPath = () => `${a.id}/${randomUUID()}.txt`;

    it('lets the owner write into their own folder (insert policy)', async () => {
      const path = aPath();
      const { error } = await a.client.storage
        .from(BUCKET.USER_UPLOADS)
        .upload(path, new Blob(['hello from a']), { contentType: 'text/plain' });
      writtenObjects.push({ bucket: BUCKET.USER_UPLOADS, path });
      expect(error).toBeNull();
    });

    it('lets the owner download their own object (select policy)', async () => {
      const path = aPath();
      const { error: uploadErr } = await a.client.storage
        .from(BUCKET.USER_UPLOADS)
        .upload(path, new Blob(['hello again']), { contentType: 'text/plain' });
      writtenObjects.push({ bucket: BUCKET.USER_UPLOADS, path });
      expect(uploadErr).toBeNull();

      const { data, error } = await a.client.storage.from(BUCKET.USER_UPLOADS).download(path);
      expect(error).toBeNull();
      expect(data).not.toBeNull();
    });

    it("forbids a second user from downloading the owner's object", async () => {
      const path = aPath();
      const { error: uploadErr } = await a.client.storage
        .from(BUCKET.USER_UPLOADS)
        .upload(path, new Blob(['private to a']), { contentType: 'text/plain' });
      writtenObjects.push({ bucket: BUCKET.USER_UPLOADS, path });
      expect(uploadErr).toBeNull();

      // RLS denial surfaces as an error / null data, never the bytes.
      const { data, error } = await b.client.storage.from(BUCKET.USER_UPLOADS).download(path);
      expect(data).toBeNull();
      expect(error).not.toBeNull();
    });

    it("forbids a second user from writing into the owner's folder", async () => {
      const path = aPath();
      const { error } = await b.client.storage
        .from(BUCKET.USER_UPLOADS)
        .upload(path, new Blob(['evil']), { contentType: 'text/plain' });
      // No successful write to clean up — insert must be rejected by RLS.
      expect(error).not.toBeNull();
    });

    it("hides the owner's object from a second user's folder listing", async () => {
      const path = aPath();
      const { error: uploadErr } = await a.client.storage
        .from(BUCKET.USER_UPLOADS)
        .upload(path, new Blob(['listed']), { contentType: 'text/plain' });
      writtenObjects.push({ bucket: BUCKET.USER_UPLOADS, path });
      expect(uploadErr).toBeNull();

      // The owner sees it in their own folder listing...
      const own = await a.client.storage.from(BUCKET.USER_UPLOADS).list(a.id);
      expect(own.error).toBeNull();
      expect(own.data?.some((f) => path.endsWith(f.name))).toBe(true);

      // ...but a second user listing the OWNER's folder gets it filtered out
      // by RLS (empty result, not an error — same shape as a Postgres
      // SELECT-own policy filtering rows rather than throwing).
      const cross = await b.client.storage.from(BUCKET.USER_UPLOADS).list(a.id);
      expect(cross.error).toBeNull();
      expect(cross.data ?? []).toEqual([]);
    });
  });

  describe(`${BUCKET.GENERATED}: server-written, owner-only read (no client writes)`, () => {
    it("lets the owner download an object the server placed in their folder", async () => {
      const path = `${a.id}/${randomUUID()}.png`;
      // No client INSERT policy on `generated` — writes happen server-side
      // via the admin (secret-key) client, which bypasses RLS entirely.
      const { error: adminUploadErr } = await admin.storage
        .from(BUCKET.GENERATED)
        .upload(path, new Blob(['fake generated bytes']), { contentType: 'image/png' });
      writtenObjects.push({ bucket: BUCKET.GENERATED, path });
      expect(adminUploadErr).toBeNull();

      const { data, error } = await a.client.storage.from(BUCKET.GENERATED).download(path);
      expect(error).toBeNull();
      expect(data).not.toBeNull();
    });

    it("forbids a second user from downloading the owner's generated object", async () => {
      const path = `${a.id}/${randomUUID()}.png`;
      const { error: adminUploadErr } = await admin.storage
        .from(BUCKET.GENERATED)
        .upload(path, new Blob(['fake generated bytes 2']), { contentType: 'image/png' });
      writtenObjects.push({ bucket: BUCKET.GENERATED, path });
      expect(adminUploadErr).toBeNull();

      const { data, error } = await b.client.storage.from(BUCKET.GENERATED).download(path);
      expect(data).toBeNull();
      expect(error).not.toBeNull();
    });

    it('forbids even the owner from uploading directly (no client insert policy)', async () => {
      const path = `${a.id}/${randomUUID()}.png`;
      const { error } = await a.client.storage
        .from(BUCKET.GENERATED)
        .upload(path, new Blob(['client cannot write here']), { contentType: 'image/png' });
      // No successful write to clean up — insert must be rejected (RLS has
      // no INSERT policy on `generated` for any uid, including the owner).
      expect(error).not.toBeNull();
    });
  });
});
