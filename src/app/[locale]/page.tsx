import Link from 'next/link';
import { setRequestLocale, getTranslations } from 'next-intl/server';

export default async function LandingPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('landing');
  const tNav = await getTranslations('nav');

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-8 px-6 py-24 text-center">
      <h1 className="max-w-2xl text-4xl font-semibold tracking-tight">
        {t('heroTitle')}
      </h1>
      <p className="max-w-xl text-lg text-zinc-600 dark:text-zinc-400">
        {t('heroSubtitle')}
      </p>
      <Link
        href={`/${locale}/login`}
        className="rounded-full bg-foreground px-6 py-3 text-background transition-colors hover:opacity-90"
      >
        {t('ctaStart')}
      </Link>
      <Link href={`/${locale}/login`} className="text-sm underline">
        {tNav('login')}
      </Link>
    </main>
  );
}
