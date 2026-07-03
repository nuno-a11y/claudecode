import type { SelfieMetrics } from '@/lib/quality-check';
import { QUALITY_REJECTION } from '@/lib/constants';

// Minimal structural shapes for the Chromium Shape Detection API (not in lib.dom).
interface Landmark { type: string; locations: { x: number; y: number }[] }
interface DetectedFace {
  boundingBox: { x: number; y: number; width: number; height: number };
  landmarks?: Landmark[];
}

/**
 * Thrown by `extractSelfieMetrics` when the browser lacks the Shape
 * Detection API. `code` is the canonical `QUALITY_REJECTION.UNSUPPORTED`
 * reason string, so callers (e.g. Task 7's Dropzone) can map this to the UI
 * without out-of-band string matching on `.message`:
 *   catch (e) { if (e instanceof QualityCheckUnsupportedError) reject(e.code); }
 */
export class QualityCheckUnsupportedError extends Error {
  readonly code = QUALITY_REJECTION.UNSUPPORTED;
  constructor() {
    super(QUALITY_REJECTION.UNSUPPORTED);
    this.name = 'QualityCheckUnsupportedError';
  }
}

export function isQualityCheckSupported(): boolean {
  return typeof (globalThis as unknown as { FaceDetector?: unknown }).FaceDetector === 'function';
}

async function fileToBitmap(file: File): Promise<ImageBitmap> {
  return await createImageBitmap(file);
}

/** Mean relative luminance (0..1) sampled from a 64×64 downscale. */
function sampleBrightness(bitmap: ImageBitmap): number {
  const w = 64;
  const h = 64;
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
  ctx.drawImage(bitmap, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  let sum = 0;
  const pixels = w * h;
  for (let i = 0; i < data.length; i += 4) {
    sum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
  }
  return sum / pixels;
}

/**
 * Frontal score (0..1) from eye/nose landmark geometry: level eyes + a nose
 * centred between them ⇒ ~1. Falls back to a coarse bounding-box aspect-ratio
 * proxy when landmarks are unavailable (some FaceDetector implementations).
 */
function frontalScore(face: DetectedFace): number {
  const eyes = (face.landmarks ?? []).filter((l) => l.type === 'eye');
  const nose = (face.landmarks ?? []).find((l) => l.type === 'nose');
  if (eyes.length < 2 || !nose) {
    const ratio = face.boundingBox.width / Math.max(1, face.boundingBox.height);
    // Frontal faces sit ~0.7–0.95 w/h; turned faces get narrower.
    return Math.max(0, Math.min(1, (ratio - 0.5) / 0.4));
  }
  const a = eyes[0].locations[0];
  const b = eyes[1].locations[0];
  const n = nose.locations[0];
  const eyeDist = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const eyeLevel = Math.abs(b.y - a.y) / eyeDist;         // 0 = perfectly level
  const midX = (a.x + b.x) / 2;
  const noseOffset = Math.abs(n.x - midX) / eyeDist;      // 0 = centred
  return Math.max(0, Math.min(1, 1 - (1.5 * eyeLevel + 1.5 * noseOffset)));
}

export async function extractSelfieMetrics(file: File): Promise<SelfieMetrics> {
  if (!isQualityCheckSupported()) {
    throw new QualityCheckUnsupportedError();
  }
  const bitmap = await fileToBitmap(file);
  const brightness = sampleBrightness(bitmap);

  const DetectorCtor = (globalThis as unknown as {
    FaceDetector: new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => {
      detect(source: ImageBitmap): Promise<DetectedFace[]>;
    };
  }).FaceDetector;

  const detector = new DetectorCtor({ fastMode: false, maxDetectedFaces: 5 });
  const faces = await detector.detect(bitmap);
  const faceCount = faces.length;
  const front = faceCount === 1 ? frontalScore(faces[0]) : 0;

  return { faceCount, brightness, frontalScore: front };
}
