import { redirect } from 'next/navigation';
import { setRequestLocale, getTranslations } from 'next-intl/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { ConsentAgeGate } from '@/components/consent/ConsentAgeGate';
import { UploadFlow } from '@/components/upload/UploadFlow';

export default async function UploadPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  // Auth gate: this route uploads biometric (selfie) data, so it must never
  // render for an unauthenticated visitor. getClaims() is the same
  // session-verifying call the P1 server actions (issueUploadUrl,
  // validateSelfieBatch) use as their trust boundary.
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) {
    redirect(`/${locale}/login`);
  }

  const t = await getTranslations('upload');

  return (
    <main className="mx-auto max-w-xl px-4 py-10">
      <h1 className="mb-6 text-xl font-semibold">{t('pageTitle')}</h1>
      <ConsentAgeGate>
        <UploadFlow locale={locale} />
      </ConsentAgeGate>
    </main>
  );
}
