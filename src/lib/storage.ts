import 'server-only';
import { createAdminSupabase } from '@/lib/supabase/admin';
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
  const admin = createAdminSupabase();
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
  const admin = createAdminSupabase();
  const { data, error } = await admin.storage.from(bucket).createSignedUrl(objectPath, expiresIn);
  if (error || !data) {
    throw new Error(`signed_download_failed: ${error?.message ?? 'no data'}`);
  }
  return data.signedUrl;
}
