import { describe, expect, it } from 'vitest';
import { safeRelativePath } from './safe-redirect';

const FALLBACK = '/ko';

describe('safeRelativePath', () => {
  it('accepts a safe same-origin relative path', () => {
    expect(safeRelativePath('/ko/create', FALLBACK)).toBe('/ko/create');
  });

  it('accepts a safe path with a query string', () => {
    expect(safeRelativePath('/ko/create?x=1', FALLBACK)).toBe('/ko/create?x=1');
  });

  it('falls back when candidate is null', () => {
    expect(safeRelativePath(null, FALLBACK)).toBe(FALLBACK);
  });

  it('falls back when candidate is undefined', () => {
    expect(safeRelativePath(undefined, FALLBACK)).toBe(FALLBACK);
  });

  it('falls back when candidate is an empty string', () => {
    expect(safeRelativePath('', FALLBACK)).toBe(FALLBACK);
  });

  it('falls back for a userinfo@host style open redirect (no leading slash)', () => {
    expect(safeRelativePath('@evil.com', FALLBACK)).toBe(FALLBACK);
  });

  it('falls back for a protocol-relative URL (//evil.com)', () => {
    expect(safeRelativePath('//evil.com', FALLBACK)).toBe(FALLBACK);
  });

  it('falls back for an absolute URL with a scheme (https://evil.com)', () => {
    expect(safeRelativePath('https://evil.com', FALLBACK)).toBe(FALLBACK);
  });

  it('falls back for a path containing a backslash trick (/\\evil.com)', () => {
    expect(safeRelativePath('/\\evil.com', FALLBACK)).toBe(FALLBACK);
  });

  it('falls back for a path not starting with a slash (evil.com)', () => {
    expect(safeRelativePath('evil.com', FALLBACK)).toBe(FALLBACK);
  });

  it('falls back for a path embedding a scheme mid-string (/redirect?url=https://evil.com)', () => {
    expect(safeRelativePath('/redirect?url=https://evil.com', FALLBACK)).toBe(FALLBACK);
  });
});
