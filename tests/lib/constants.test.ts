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
