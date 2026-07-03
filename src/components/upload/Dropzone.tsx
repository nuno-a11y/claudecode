'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { createBrowserSupabase } from '@/lib/supabase/client';
import { issueUploadUrl } from '@/app/actions/upload';
import { extractSelfieMetrics, isQualityCheckSupported, QualityCheckUnsupportedError } from '@/lib/quality-metrics';
import { evaluateSelfieQuality, type QualityReason } from '@/lib/quality-check';
import { BUCKET, UPLOAD, QUALITY_REJECTION } from '@/lib/constants';

export interface UploadedSelfie {
  path: string;
  fileName: string;
}

export interface DropzoneProps {
  onChange: (accepted: UploadedSelfie[]) => void;
}

type ItemStatus = 'checking' | 'uploading' | 'done' | 'rejected' | 'error';

interface Item {
  id: string; // stable unique id (crypto.randomUUID()) — NOT the filename.
  fileName: string;
  status: ItemStatus;
  progress: number; // 0..100
  reasons?: QualityReason[];
  path?: string;
}

export function Dropzone({ onChange }: DropzoneProps) {
  const t = useTranslations('upload');
  const [items, setItems] = useState<Item[]>([]);

  // Report accepted (fully-uploaded) selfies to the parent whenever items change.
  // Emitting from an effect — not from inside the setItems updater — keeps the
  // updater pure (safe under React 19 StrictMode double-invocation) and avoids
  // React's "cannot update a component while rendering a different one" error
  // that firing the parent's onChange during Dropzone's render would cause.
  useEffect(() => {
    const accepted = items
      .filter((i) => i.status === 'done' && i.path)
      .map((i) => ({ path: i.path as string, fileName: i.fileName }));
    onChange(accepted);
  }, [items, onChange]);

  // Carry-forward from Task 7 review: items used to be keyed/patched by
  // `file.name`, so two same-named files in one selection collided — both a
  // duplicate React `key` and a `patch()` that updated BOTH rows at once
  // (whichever quality result resolved second would clobber the first's
  // state too). Each selected file now gets its own `crypto.randomUUID()`
  // identity up front; `patch` and the React `key` both target that id, so
  // same-named files stay fully independent.
  const patch = useCallback((id: string, changes: Partial<Item>) => {
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...changes } : i)));
  }, []);

  const handleFiles = useCallback(
    async (files: File[]) => {
      const supabase = createBrowserSupabase();
      const supported = isQualityCheckSupported();
      const withIds = files.map((file) => ({ file, id: crypto.randomUUID() }));

      // Seed rows so progress renders immediately.
      setItems((prev) => [
        ...prev,
        ...withIds.map<Item>(({ file, id }) => ({ id, fileName: file.name, status: 'checking', progress: 0 })),
      ]);

      for (const { file, id } of withIds) {
        // Basic guards before any work.
        if (!UPLOAD.ALLOWED_CONTENT_TYPES.includes(file.type as (typeof UPLOAD.ALLOWED_CONTENT_TYPES)[number])) {
          patch(id, { status: 'rejected', reasons: [QUALITY_REJECTION.UNSUPPORTED] });
          continue;
        }
        if (file.size > UPLOAD.MAX_FILE_BYTES) {
          patch(id, { status: 'error' });
          continue;
        }

        // In-flow quality check.
        if (!supported) {
          patch(id, { status: 'rejected', reasons: [QUALITY_REJECTION.UNSUPPORTED] });
          continue;
        }
        try {
          const metrics = await extractSelfieMetrics(file);
          const result = evaluateSelfieQuality(metrics);
          if (!result.ok) {
            patch(id, { status: 'rejected', reasons: result.reasons });
            continue;
          }
        } catch (err) {
          // Carry-forward from Task 3 review: `extractSelfieMetrics` throws a
          // typed `QualityCheckUnsupportedError` (browsers without the Shape
          // Detection API). Map it via `instanceof` to its own canonical
          // `.code` (=QUALITY_REJECTION.UNSUPPORTED) rather than string-matching
          // `.message`. Any OTHER error (e.g. a corrupt/undecodable image) is a
          // genuine failure, not an "unsupported browser" — surface it as an
          // upload error instead of a misleading rejection reason, and never
          // let the raw Error propagate to the UI.
          if (err instanceof QualityCheckUnsupportedError) {
            patch(id, { status: 'rejected', reasons: [err.code] });
          } else {
            patch(id, { status: 'error', progress: 0 });
          }
          continue;
        }

        // Passed quality → mint signed URL and upload directly to Storage.
        try {
          patch(id, { status: 'uploading', progress: 10 });
          const { path, token } = await issueUploadUrl({ contentType: file.type, size: file.size });
          const { error } = await supabase.storage
            .from(BUCKET.USER_UPLOADS)
            .uploadToSignedUrl(path, token, file);
          if (error) {
            patch(id, { status: 'error', progress: 0 });
            continue;
          }
          patch(id, { status: 'done', progress: 100, path });
        } catch {
          patch(id, { status: 'error', progress: 0 });
        }
      }
    },
    [patch],
  );

  return (
    <div>
      <label
        htmlFor="selfie-input"
        className="block cursor-pointer rounded-xl border-2 border-dashed border-neutral-300 p-8 text-center"
      >
        <span className="text-sm text-neutral-600">{t('hint')}</span>
        <input
          id="selfie-input"
          data-testid="file-input"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          className="sr-only"
          onChange={(e) => handleFiles(Array.from(e.target.files ?? []))}
        />
      </label>

      <ul className="mt-4 space-y-2">
        {items.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-3 text-sm">
            <span className="truncate">{item.fileName}</span>
            {item.status === 'rejected' ? (
              <span data-testid={`reject-${item.id}`} className="text-red-600">
                {(item.reasons ?? []).map((reason) => t(`reject.${reason}`)).join(', ')}
              </span>
            ) : item.status === 'error' ? (
              <span className="text-red-600">{t('status.error')}</span>
            ) : item.status === 'done' ? (
              <span className="text-green-600">{t('status.done')}</span>
            ) : (
              <span className="text-neutral-500">
                {item.status === 'checking' ? t('status.checking') : t('status.uploading', { progress: item.progress })}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
