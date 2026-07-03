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
