// First React component test in the repo — routed to jsdom via vitest.config.ts's
// environmentMatchGlobs (**/*.test.tsx → jsdom); default env stays 'node' for
// everything else so live integration suites are unaffected.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../messages/ko.json';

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

// Dropzone renders its copy (hint/status/reject reasons) via next-intl's
// `upload` namespace, so it must be rendered under a NextIntlClientProvider
// even in tests. Real ko messages are used so assertions can reference the
// actual catalog strings instead of duplicating translated text inline.
function renderDropzone(onChange: (accepted: unknown) => void) {
  return render(
    <NextIntlClientProvider locale="ko" messages={ko}>
      <Dropzone onChange={onChange} />
    </NextIntlClientProvider>,
  );
}

// Items are keyed by a per-file crypto.randomUUID() (not the filename), so
// the reject/error text can't be looked up by a predictable data-testid.
// Locate the row via its filename text instead.
function rowFor(fileName: string) {
  const row = screen.getByText(fileName).closest('li');
  if (!row) throw new Error(`no row found for ${fileName}`);
  return row;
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
    renderDropzone(onChange);
    await userEvent.upload(screen.getByTestId('file-input'), jpeg('ok.jpg'));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([{ path: 'uid-1/a.jpg', fileName: 'ok.jpg' }]));
    expect(issueUploadUrl).toHaveBeenCalledTimes(1);
    expect(uploadToSignedUrl).toHaveBeenCalledTimes(1);
  });

  it('rejects a multi-face selfie in flow and never uploads it', async () => {
    vi.mocked(extractSelfieMetrics).mockResolvedValue(multi);
    const onChange = vi.fn();
    renderDropzone(onChange);
    await userEvent.upload(screen.getByTestId('file-input'), jpeg('bad.jpg'));
    await waitFor(() => expect(rowFor('bad.jpg')).toHaveTextContent(ko.upload.reject.multi_face));
    expect(issueUploadUrl).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith([]); // nothing accepted
  });

  it('rejects a selfie with a friendly reason (not a raw Error) when the browser is unsupported', async () => {
    // extractSelfieMetrics throws the typed QualityCheckUnsupportedError (e.g. no
    // FaceDetector). Dropzone MUST catch it via `instanceof` and map `err.code`
    // to the reject reason — never let the raw Error propagate to the UI.
    vi.mocked(extractSelfieMetrics).mockRejectedValue(new QualityCheckUnsupportedError());
    const onChange = vi.fn();
    renderDropzone(onChange);
    await userEvent.upload(screen.getByTestId('file-input'), jpeg('unsupported.jpg'));
    await waitFor(() =>
      expect(rowFor('unsupported.jpg')).toHaveTextContent(ko.upload.reject.unsupported_browser),
    );
    expect(issueUploadUrl).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it('surfaces a generic (non-QualityCheckUnsupportedError) extraction failure as an upload error, not a rejection', async () => {
    // A corrupt/undecodable image, or any other unexpected failure inside
    // extractSelfieMetrics, is a genuine error — NOT an "unsupported browser"
    // rejection. It must land in the 'error' status (never 'rejected') and
    // must never reach issueUploadUrl.
    vi.mocked(extractSelfieMetrics).mockRejectedValue(new Error('corrupt image'));
    const onChange = vi.fn();
    renderDropzone(onChange);
    await userEvent.upload(screen.getByTestId('file-input'), jpeg('corrupt.jpg'));
    await waitFor(() => expect(rowFor('corrupt.jpg')).toHaveTextContent(ko.upload.status.error));
    expect(issueUploadUrl).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it('keeps two same-named files independent (unique id, not filename, identifies each row)', async () => {
    // Two files sharing a name used to collide: same React `key` and the same
    // `patch()` target, so one file's quality result clobbered the other's
    // row. Give the first file a passing result and the second a rejection;
    // both outcomes must land on distinct rows.
    vi.mocked(extractSelfieMetrics).mockResolvedValueOnce(good).mockResolvedValueOnce(multi);
    const onChange = vi.fn();
    renderDropzone(onChange);
    await userEvent.upload(screen.getByTestId('file-input'), [jpeg('dup.jpg'), jpeg('dup.jpg')]);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([{ path: 'uid-1/a.jpg', fileName: 'dup.jpg' }]));
    const rows = screen.getAllByText('dup.jpg').map((el) => el.closest('li'));
    expect(rows).toHaveLength(2);
    const texts = rows.map((r) => r?.textContent ?? '');
    expect(texts.some((t) => t.includes(ko.upload.status.done))).toBe(true);
    expect(texts.some((t) => t.includes(ko.upload.reject.multi_face))).toBe(true);
  });
});
