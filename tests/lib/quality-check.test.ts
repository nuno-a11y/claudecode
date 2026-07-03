import { describe, it, expect } from 'vitest';
import { evaluateSelfieQuality } from '@/lib/quality-check';
import { QUALITY } from '@/lib/constants';

const good = { faceCount: 1, brightness: 0.55, frontalScore: 0.9 };

// Helper to build a valid baseline metrics object with one field overridden.
const metricsWithOverride = (overrides: Partial<typeof good> = {}) => ({
  ...good,
  ...overrides,
});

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

  describe('boundary cases — faceCount', () => {
    it(`accepts exactly REQUIRED_FACE_COUNT (${QUALITY.REQUIRED_FACE_COUNT})`, () => {
      const r = evaluateSelfieQuality(
        metricsWithOverride({ faceCount: QUALITY.REQUIRED_FACE_COUNT })
      );
      expect(r.ok).toBe(true);
      expect(r.reasons).not.toContain('multi_face');
    });
    it(`rejects REQUIRED_FACE_COUNT + 1 (${QUALITY.REQUIRED_FACE_COUNT + 1})`, () => {
      const r = evaluateSelfieQuality(
        metricsWithOverride({ faceCount: QUALITY.REQUIRED_FACE_COUNT + 1 })
      );
      expect(r.reasons).toContain('multi_face');
    });
  });

  describe('boundary cases — brightness MIN', () => {
    it(`accepts exactly MIN_BRIGHTNESS (${QUALITY.MIN_BRIGHTNESS})`, () => {
      const r = evaluateSelfieQuality(
        metricsWithOverride({ brightness: QUALITY.MIN_BRIGHTNESS })
      );
      expect(r.ok).toBe(true);
      expect(r.reasons).not.toContain('low_light');
    });
    it(`rejects just below MIN_BRIGHTNESS (${QUALITY.MIN_BRIGHTNESS - 0.001})`, () => {
      const r = evaluateSelfieQuality(
        metricsWithOverride({ brightness: QUALITY.MIN_BRIGHTNESS - 0.001 })
      );
      expect(r.reasons).toContain('low_light');
    });
  });

  describe('boundary cases — brightness MAX', () => {
    it(`accepts exactly MAX_BRIGHTNESS (${QUALITY.MAX_BRIGHTNESS})`, () => {
      const r = evaluateSelfieQuality(
        metricsWithOverride({ brightness: QUALITY.MAX_BRIGHTNESS })
      );
      expect(r.ok).toBe(true);
      expect(r.reasons).not.toContain('overexposed');
    });
    it(`rejects just above MAX_BRIGHTNESS (${QUALITY.MAX_BRIGHTNESS + 0.001})`, () => {
      const r = evaluateSelfieQuality(
        metricsWithOverride({ brightness: QUALITY.MAX_BRIGHTNESS + 0.001 })
      );
      expect(r.reasons).toContain('overexposed');
    });
  });

  describe('boundary cases — frontalScore MIN', () => {
    it(`accepts exactly MIN_FRONTAL_SCORE (${QUALITY.MIN_FRONTAL_SCORE})`, () => {
      const r = evaluateSelfieQuality(
        metricsWithOverride({ frontalScore: QUALITY.MIN_FRONTAL_SCORE })
      );
      expect(r.ok).toBe(true);
      expect(r.reasons).not.toContain('not_frontal');
    });
    it(`rejects just below MIN_FRONTAL_SCORE (${QUALITY.MIN_FRONTAL_SCORE - 0.001})`, () => {
      const r = evaluateSelfieQuality(
        metricsWithOverride({ frontalScore: QUALITY.MIN_FRONTAL_SCORE - 0.001 })
      );
      expect(r.reasons).toContain('not_frontal');
    });
  });
});
