// Unit-tests UploadFlow's own logic (the UPLOAD.MIN_SELFIES..MAX_SELFIES count
// gate on Continue, and the server re-validation call before advancing) in
// isolation from Dropzone's internals — Dropzone.test.tsx already covers the
// per-file upload/quality-check behavior in depth. Dropzone is replaced here
// with a minimal stand-in that lets each test drive `onChange` directly.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../messages/ko.json';
import type { UploadedSelfie } from '@/components/upload/Dropzone';

vi.mock('@/components/upload/Dropzone', () => ({
  Dropzone: ({ onChange }: { onChange: (accepted: UploadedSelfie[]) => void }) => {
    const makeBatch = (n: number): UploadedSelfie[] =>
      Array.from({ length: n }, (_, i) => ({ path: `uid-1/${i}.jpg`, fileName: `${i}.jpg` }));
    return (
      <div>
        <button type="button" data-testid="simulate-9" onClick={() => onChange(makeBatch(9))}>
          9
        </button>
        <button type="button" data-testid="simulate-12" onClick={() => onChange(makeBatch(12))}>
          12
        </button>
      </div>
    );
  },
}));

const validateSelfieBatch = vi.fn();
vi.mock('@/app/actions/upload', () => ({ validateSelfieBatch: (...args: unknown[]) => validateSelfieBatch(...args) }));

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

import { UploadFlow } from '@/components/upload/UploadFlow';

function renderFlow() {
  return render(
    <NextIntlClientProvider locale="ko" messages={ko}>
      <UploadFlow locale="ko" />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  validateSelfieBatch.mockReset();
  push.mockReset();
});

describe('UploadFlow', () => {
  it('keeps Continue disabled below the 10-selfie minimum', async () => {
    renderFlow();
    await userEvent.click(screen.getByTestId('simulate-9'));
    expect(screen.getByRole('button', { name: ko.upload.continue })).toBeDisabled();
  });

  it('enables Continue within the 10-15 range and, on click, re-validates server-side then advances', async () => {
    renderFlow();
    validateSelfieBatch.mockResolvedValue({ ok: true, paths: [] });
    await userEvent.click(screen.getByTestId('simulate-12'));
    const button = screen.getByRole('button', { name: ko.upload.continue });
    expect(button).toBeEnabled();

    await userEvent.click(button);
    await waitFor(() => expect(push).toHaveBeenCalledWith('/ko/create/style?src=uid-1%2F0.jpg&src=uid-1%2F1.jpg&src=uid-1%2F2.jpg&src=uid-1%2F3.jpg&src=uid-1%2F4.jpg&src=uid-1%2F5.jpg&src=uid-1%2F6.jpg&src=uid-1%2F7.jpg&src=uid-1%2F8.jpg&src=uid-1%2F9.jpg&src=uid-1%2F10.jpg&src=uid-1%2F11.jpg'));
    expect(validateSelfieBatch).toHaveBeenCalledWith({
      paths: Array.from({ length: 12 }, (_, i) => `uid-1/${i}.jpg`),
    });
  });

  it('shows an error and does not navigate when server re-validation rejects the batch', async () => {
    renderFlow();
    validateSelfieBatch.mockRejectedValue(new Error('path_ownership_violation'));
    await userEvent.click(screen.getByTestId('simulate-12'));
    await userEvent.click(screen.getByRole('button', { name: ko.upload.continue }));

    await waitFor(() => expect(screen.getByText(ko.upload.batchError)).toBeInTheDocument());
    expect(push).not.toHaveBeenCalled();
  });
});
