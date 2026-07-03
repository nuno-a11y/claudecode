'use server';

import { z } from 'zod';
import { createServerSupabase } from '@/lib/supabase/server';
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

/**
 * Resolve the authenticated caller's uid from the session — the ONLY source of
 * truth for {uid} in this file. Never accept a uid/path from client input; that
 * is the trust boundary Task 4's createSignedUpload deliberately deferred here.
 */
async function requireUid(): Promise<string> {
  const supabase = await createServerSupabase();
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
  const { contentType } = IssueSchema.parse(input);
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
