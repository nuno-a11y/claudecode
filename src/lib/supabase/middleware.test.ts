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
