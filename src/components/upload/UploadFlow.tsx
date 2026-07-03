'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Dropzone, type UploadedSelfie } from '@/components/upload/Dropzone';
import { validateSelfieBatch } from '@/app/actions/upload';
import { UPLOAD } from '@/lib/constants';

export interface UploadFlowProps {
  locale: string;
}

/**
 * Client flow that owns the accepted-selfie batch handed up by `Dropzone`,
 * enforces the UPLOAD.MIN_SELFIES..MAX_SELFIES count gate (Continue stays
 * disabled outside that range), and — before advancing — re-validates the
 * batch server-side via `validateSelfieBatch` (defence-in-depth: the count
 * window and per-uid path ownership are re-checked server-side, never trusted
 * from client state alone).
 */
export function UploadFlow({ locale }: UploadFlowProps) {
  const t = useTranslations('upload');
  const router = useRouter();
  const [accepted, setAccepted] = useState<UploadedSelfie[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const count = accepted.length;
  const withinRange = count >= UPLOAD.MIN_SELFIES && count <= UPLOAD.MAX_SELFIES;

  async function onContinue() {
    setBusy(true);
    setError(null);
    try {
      await validateSelfieBatch({ paths: accepted.map((a) => a.path) });
      // Selfie paths are carried forward via query for the P2 style/generate step.
      const q = new URLSearchParams();
      accepted.forEach((a) => q.append('src', a.path));
      router.push(`/${locale}/create/style?${q.toString()}`);
    } catch {
      setError(t('batchError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <Dropzone onChange={setAccepted} />
      <p className="text-sm text-neutral-600">
        {t('count', { count, min: UPLOAD.MIN_SELFIES, max: UPLOAD.MAX_SELFIES })}
      </p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <button
        type="button"
        disabled={!withinRange || busy}
        onClick={onContinue}
        className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
      >
        {busy ? t('continueBusy') : t('continue')}
      </button>
    </div>
  );
}
