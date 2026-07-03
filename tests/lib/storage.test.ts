import { describe, it, expect, vi, beforeEach } from 'vitest';

const from = vi.fn();
vi.mock('@/lib/supabase/admin', () => ({
  createAdminSupabase: () => ({ storage: { from } }),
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
