import { QUALITY, QUALITY_REJECTION } from '@/lib/constants';

/** Metrics extracted from a single selfie by the browser-side detector. */
export interface SelfieMetrics {
  faceCount: number;
  brightness: number;   // mean relative luminance, 0..1
  frontalScore: number; // 0..1, 1 = perfectly frontal
}

export type QualityReason = (typeof QUALITY_REJECTION)[keyof typeof QUALITY_REJECTION];

export interface QualityResult {
  ok: boolean;
  reasons: QualityReason[];
}

/**
 * Pure, deterministic quality decision. All I/O (decode, face detection) is done
 * upstream and passed in as SelfieMetrics so this stays trivially unit-testable.
 */
export function evaluateSelfieQuality(m: SelfieMetrics): QualityResult {
  const reasons: QualityReason[] = [];

  if (m.faceCount <= 0) {
    reasons.push(QUALITY_REJECTION.NO_FACE);
  } else if (m.faceCount > QUALITY.REQUIRED_FACE_COUNT) {
    reasons.push(QUALITY_REJECTION.MULTI_FACE);
  }

  if (m.brightness < QUALITY.MIN_BRIGHTNESS) {
    reasons.push(QUALITY_REJECTION.LOW_LIGHT);
  } else if (m.brightness > QUALITY.MAX_BRIGHTNESS) {
    reasons.push(QUALITY_REJECTION.OVEREXPOSED);
  }

  // Frontal-ness is only meaningful for exactly one detected face.
  if (m.faceCount === QUALITY.REQUIRED_FACE_COUNT && m.frontalScore < QUALITY.MIN_FRONTAL_SCORE) {
    reasons.push(QUALITY_REJECTION.NOT_FRONTAL);
  }

  return { ok: reasons.length === 0, reasons };
}
