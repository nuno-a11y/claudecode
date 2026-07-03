// First React component test in the repo — routed to jsdom via vitest.config.ts's
// environmentMatchGlobs (**/*.test.tsx → jsdom); default env stays 'node' for
// everything else so live integration suites are unaffected.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/lib/quality-metrics', async () => {
  const actual = await vi.importActual<typeof import('@/lib/quality-metrics')>('@/lib/quality-metrics');
  return {
    isQualityCheckSupported: () => true,
    extractSelfieMetrics: vi.fn(),
    QualityCheckUnsupportedError: actual.QualityCheckUnsupportedError,
  };
});
vi.mock('@/app/actions/upload', () => ({ issueUploadUrl: vi.fn() }));
const uploadToSignedUrl = vi.fn();
// Real export is `createBrowserSupabase` (NOT `createClient`) — see
// src/lib/supabase/client.ts.
vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabase: () => ({ storage: { from: () => ({ uploadToSignedUrl }) } }),
}));

import { Dropzone } from '@/components/upload/Dropzone';
import { extractSelfieMetrics, QualityCheckUnsupportedError } from '@/lib/quality-metrics';
import { issueUploadUrl } from '@/app/actions/upload';

const good = { faceCount: 1, brightness: 0.5, frontalScore: 0.9 };
const multi = { faceCount: 2, brightness: 0.5, frontalScore: 0 };

function jpeg(name: string) {
  return new File([new Uint8Array([1, 2, 3])], name, { type: 'image/jpeg' });
}

beforeEach(() => {
  vi.mocked(extractSelfieMetrics).mockReset();
  vi.mocked(issueUploadUrl).mockReset();
  uploadToSignedUrl.mockReset();
  vi.mocked(issueUploadUrl).mockResolvedValue({ path: 'uid-1/a.jpg', signedUrl: 'https://s', token: 't' });
  uploadToSignedUrl.mockResolvedValue({ data: { path: 'uid-1/a.jpg' }, error: null });
});

describe('Dropzone', () => {
  it('uploads a passing selfie and reports it via onChange', async () => {
    vi.mocked(extractSelfieMetrics).mockResolvedValue(good);
    const onChange = vi.fn();
    render(<Dropzone onChange={onChange} />);
    await userEvent.upload(screen.getByTestId('file-input'), jpeg('ok.jpg'));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([{ path: 'uid-1/a.jpg', fileName: 'ok.jpg' }]));
    expect(issueUploadUrl).toHaveBeenCalledTimes(1);
    expect(uploadToSignedUrl).toHaveBeenCalledTimes(1);
  });

  it('rejects a multi-face selfie in flow and never uploads it', async () => {
    vi.mocked(extractSelfieMetrics).mockResolvedValue(multi);
    const onChange = vi.fn();
    render(<Dropzone onChange={onChange} />);
    await userEvent.upload(screen.getByTestId('file-input'), jpeg('bad.jpg'));
    await waitFor(() => expect(screen.getByTestId('reject-bad.jpg')).toHaveTextContent('multi_face'));
    expect(issueUploadUrl).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith([]); // nothing accepted
  });

  it('rejects a selfie with a friendly reason (not a raw Error) when the browser is unsupported', async () => {
    // extractSelfieMetrics throws the typed QualityCheckUnsupportedError (e.g. no
    // FaceDetector). Dropzone MUST catch it via `instanceof` and map `err.code`
    // to the reject reason — never let the raw Error propagate to the UI.
    vi.mocked(extractSelfieMetrics).mockRejectedValue(new QualityCheckUnsupportedError());
    const onChange = vi.fn();
    render(<Dropzone onChange={onChange} />);
    await userEvent.upload(screen.getByTestId('file-input'), jpeg('unsupported.jpg'));
    await waitFor(() =>
      expect(screen.getByTestId('reject-unsupported.jpg')).toHaveTextContent('unsupported_browser'),
    );
    expect(issueUploadUrl).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
