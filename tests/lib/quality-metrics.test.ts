// @vitest-environment jsdom
//
// This suite fakes the browser-only Shape Detection / OffscreenCanvas APIs
// (absent in jsdom) directly on globalThis, so it is deterministic and does
// not decode any real image bytes. Routed to jsdom (rather than the default
// node environment) per the harness's environmentMatchGlobs convention for
// browser-facing modules; see vitest.config.ts.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { extractSelfieMetrics, isQualityCheckSupported, QualityCheckUnsupportedError } from '@/lib/quality-metrics';
import { QUALITY_REJECTION } from '@/lib/constants';

// Mirrors the minimal Shape Detection API shapes used by src/lib/quality-metrics.ts.
interface LandmarkFixture { type: string; locations: { x: number; y: number }[] }
interface FaceFixture {
  boundingBox: { x: number; y: number; width: number; height: number };
  landmarks: LandmarkFixture[];
}

// Assignable window for the browser-only globals under test — untyped in
// lib.dom (FaceDetector) or intentionally faked rather than using the real
// implementation (OffscreenCanvas, createImageBitmap) so jsdom stays deterministic.
type FakeableGlobal = Record<string, unknown>;

// --- Fakes for the browser image + detection APIs (absent in jsdom) ---
// `grey` writes an R=G=B=grey pixel to every pixel (uniform luminance test
// fixture). `pixel` writes an explicit non-uniform {r,g,b} to every pixel —
// needed to pin the BT.709 luma weights themselves (grey pixels pass under
// ANY weight set that sums to 1, including a plain average).
function installBrowserFakes(opts: { faces: FaceFixture[]; grey?: number; pixel?: { r: number; g: number; b: number } }) {
  const g = globalThis as unknown as FakeableGlobal;
  g.createImageBitmap = vi.fn(async () => ({ width: 100, height: 100 }));
  g.OffscreenCanvas = class {
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
    getContext() {
      const { r, g: gr, b } = opts.pixel ?? { r: opts.grey ?? 0, g: opts.grey ?? 0, b: opts.grey ?? 0 };
      const len = this.width * this.height * 4;
      const data = new Uint8ClampedArray(len);
      for (let i = 0; i < len; i += 4) {
        data[i] = r; data[i + 1] = gr; data[i + 2] = b; data[i + 3] = 255;
      }
      return {
        drawImage: () => {},
        getImageData: () => ({ data }),
      };
    }
  };
  g.FaceDetector = class {
    async detect() { return opts.faces; }
  };
}

function clearBrowserFakes() {
  const g = globalThis as unknown as FakeableGlobal;
  delete g.createImageBitmap;
  delete g.OffscreenCanvas;
  delete g.FaceDetector;
}

const frontalFace: FaceFixture = {
  boundingBox: { x: 20, y: 20, width: 60, height: 70 },
  landmarks: [
    { type: 'eye', locations: [{ x: 40, y: 40 }] },
    { type: 'eye', locations: [{ x: 60, y: 40 }] },
    { type: 'nose', locations: [{ x: 50, y: 55 }] },
  ],
};

const fakeFile = new File([new Uint8Array([1, 2, 3])], 'selfie.jpg', { type: 'image/jpeg' });

afterEach(() => { clearBrowserFakes(); vi.restoreAllMocks(); });

describe('isQualityCheckSupported', () => {
  it('is false when FaceDetector is missing', () => {
    clearBrowserFakes();
    expect(isQualityCheckSupported()).toBe(false);
  });
  it('is true when FaceDetector exists', () => {
    installBrowserFakes({ faces: [], grey: 128 });
    expect(isQualityCheckSupported()).toBe(true);
  });
});

describe('extractSelfieMetrics', () => {
  it('throws a typed QualityCheckUnsupportedError mapped to QUALITY_REJECTION.UNSUPPORTED when unsupported', async () => {
    clearBrowserFakes();
    await expect(extractSelfieMetrics(fakeFile)).rejects.toThrow(QualityCheckUnsupportedError);
    try {
      await extractSelfieMetrics(fakeFile);
      expect.unreachable('extractSelfieMetrics should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(QualityCheckUnsupportedError);
      expect((e as QualityCheckUnsupportedError).code).toBe(QUALITY_REJECTION.UNSUPPORTED);
    }
  });

  it('reports one face, mid brightness (~0.5) and a high frontal score', async () => {
    installBrowserFakes({ faces: [frontalFace], grey: 128 });
    const m = await extractSelfieMetrics(fakeFile);
    expect(m.faceCount).toBe(1);
    expect(m.brightness).toBeCloseTo(128 / 255, 2);
    expect(m.frontalScore).toBeGreaterThan(0.6);
  });

  it('pins the BT.709 red coefficient (0.2126) for a pure-red pixel, not a plain average (0.333)', async () => {
    installBrowserFakes({ faces: [], pixel: { r: 255, g: 0, b: 0 } });
    const m = await extractSelfieMetrics(fakeFile);
    expect(m.brightness).toBeCloseTo(0.2126, 3);
  });

  it('pins the BT.709 green coefficient (0.7152) for a pure-green pixel, not a plain average (0.333)', async () => {
    installBrowserFakes({ faces: [], pixel: { r: 0, g: 255, b: 0 } });
    const m = await extractSelfieMetrics(fakeFile);
    expect(m.brightness).toBeCloseTo(0.7152, 3);
  });

  it('reports a low frontal score for a turned head (tilted eyes + off-centre nose)', async () => {
    const turned = {
      boundingBox: { x: 20, y: 20, width: 60, height: 70 },
      landmarks: [
        { type: 'eye', locations: [{ x: 40, y: 40 }] },
        { type: 'eye', locations: [{ x: 60, y: 58 }] },
        { type: 'nose', locations: [{ x: 78, y: 55 }] },
      ],
    };
    installBrowserFakes({ faces: [turned], grey: 128 });
    const m = await extractSelfieMetrics(fakeFile);
    expect(m.frontalScore).toBeLessThan(0.6);
  });

  it('counts multiple faces', async () => {
    installBrowserFakes({ faces: [frontalFace, frontalFace], grey: 128 });
    const m = await extractSelfieMetrics(fakeFile);
    expect(m.faceCount).toBe(2);
    expect(m.frontalScore).toBe(0); // frontal not computed for multi-face
  });
});
