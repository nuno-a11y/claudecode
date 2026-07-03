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
