'use client';

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

export interface ConsentAgeGateProps {
  children: ReactNode;
}

/**
 * P1-minimal PIPA consent + age gate shown BEFORE any selfie (biometric) upload.
 * Requires three explicit consents: (1) own photo / rights, (2) age >= 14,
 * (3) cross-border (US OpenAI/Google) transfer. Children (the uploader) render
 * only once all three are checked.
 *
 * DEFERRED to P4: persisting the consent event (who/when/policy version) and
 * real age verification. This component only gates the in-flow UI here.
 */
export function ConsentAgeGate({ children }: ConsentAgeGateProps) {
  const t = useTranslations('consent');
  const [ownPhoto, setOwnPhoto] = useState(false);
  const [age, setAge] = useState(false);
  const [transfer, setTransfer] = useState(false);
  const allGiven = ownPhoto && age && transfer;

  return (
    <div>
      {!allGiven && (
        <fieldset className="space-y-3 rounded-xl border border-neutral-300 p-5">
          <legend className="px-1 text-sm font-medium">{t('legend')}</legend>
          <label className="flex items-start gap-2 text-sm">
            <input
              data-testid="consent-own-photo"
              type="checkbox"
              checked={ownPhoto}
              onChange={(e) => setOwnPhoto(e.target.checked)}
            />
            <span>{t('ownPhoto')}</span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              data-testid="consent-age"
              type="checkbox"
              checked={age}
              onChange={(e) => setAge(e.target.checked)}
            />
            <span>{t('age')}</span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              data-testid="consent-transfer"
              type="checkbox"
              checked={transfer}
              onChange={(e) => setTransfer(e.target.checked)}
            />
            <span>{t('transfer')}</span>
          </label>
        </fieldset>
      )}
      {allGiven && children}
    </div>
  );
}
