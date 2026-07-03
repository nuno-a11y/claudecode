import { setRequestLocale, getTranslations } from 'next-intl/server';
import { signInWithKakao, signInWithGoogle } from '@/lib/auth/actions';

export default async function LoginPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { locale } = await params;
  const { error } = await searchParams;
  setRequestLocale(locale);
  const t = await getTranslations('login');

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 px-6 py-24">
      <div className="flex flex-col items-center gap-2 text-center">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-zinc-600 dark:text-zinc-400">{t('subtitle')}</p>
      </div>
      {error && <p className="text-sm text-red-600">{t('error')}</p>}
      <div className="flex w-full max-w-xs flex-col gap-3">
        <form action={signInWithKakao}>
          <button
            type="submit"
            className="w-full rounded-lg bg-[#FEE500] px-4 py-3 font-medium text-black/85 transition-colors hover:brightness-95"
          >
            {t('kakao')}
          </button>
        </form>
        <form action={signInWithGoogle}>
          <button
            type="submit"
            className="w-full rounded-lg border border-zinc-300 bg-white px-4 py-3 font-medium text-zinc-800 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          >
            {t('google')}
          </button>
        </form>
      </div>
    </main>
  );
}
