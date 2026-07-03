import { describe, it, expect, vi, beforeEach } from 'vitest';

const { getClaims, createSignedUpload } = vi.hoisted(() => ({
  getClaims: vi.fn(),
  createSignedUpload: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerSupabase: async () => ({ auth: { getClaims } }),
}));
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
