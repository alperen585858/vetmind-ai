import type { ReactNode } from 'react'
import { Lock, UserRound } from 'lucide-react'
import { LocalizedLink } from '../shell/LocalizedLink'
import { LanguageSwitcher } from '../shell/LanguageSwitcher'
import { useLocale } from '../shell/LocaleContext'

/** Light sign-in look shared by the sign-in and sign-up pages: header, two columns, footer. */
export function AuthPageShell({
  current,
  hero,
  children,
}: {
  /** Which header button is the page itself; none on the small pages (forgot password, links). */
  current?: 'login' | 'register'
  /** Left column (title and short text); without it the card stands alone in the middle. */
  hero?: ReactNode
  /** Right column: the form card and anything under it. */
  children: ReactNode
}) {
  const { t } = useLocale()
  // Phones: the buttons keep their icon and lose the word, so the header fits (no sideways scroll).
  const pill = 'inline-flex items-center gap-2 rounded-full px-3 py-2 text-sm font-semibold sm:px-4'
  const active = `${pill} bg-sky-500 text-white shadow-sm ring-2 ring-sky-200`
  const idle = `${pill} border border-sky-400 bg-white text-sky-600 transition hover:bg-sky-50`

  return (
    <div className="flex min-h-screen flex-col bg-sky-50 font-display text-navy-900">
      <header className="sticky top-0 z-40 border-b border-sky-100/80 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-[72px] max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <LocalizedLink to="/" className="flex items-center gap-3" aria-label={t('landing.homeAria')}>
            <span className="relative flex h-11 w-11 items-center justify-center rounded-full bg-gradient-to-br from-sky-300 via-sky-500 to-navy-800 shadow-md ring-2 ring-sky-100">
              <span className="text-lg font-bold tracking-tight text-white">V</span>
            </span>
            <span className="leading-tight">
              <span className="block text-[1.35rem] font-bold tracking-tight text-navy-900">VetMind</span>
              <span className="hidden text-[0.7rem] font-medium uppercase tracking-[0.18em] text-sky-500 sm:block">
                {t('landing.tagline')}
              </span>
            </span>
          </LocalizedLink>

          <div className="flex items-center gap-2 sm:gap-3">
            <LanguageSwitcher persistRemote={false} size="sm" />
            <LocalizedLink
              to="/giris"
              className={current === 'login' ? active : idle}
              aria-current={current === 'login' ? 'page' : undefined}
            >
              <Lock className="h-3.5 w-3.5" aria-hidden />
              <span className="sr-only sm:not-sr-only">{t('landing.login')}</span>
            </LocalizedLink>
            <LocalizedLink
              to="/kayit"
              className={current === 'register' ? active : idle}
              aria-current={current === 'register' ? 'page' : undefined}
            >
              <UserRound className="h-3.5 w-3.5" aria-hidden />
              <span className="sr-only sm:not-sr-only">{t('landing.register')}</span>
            </LocalizedLink>
          </div>
        </div>
      </header>

      <main className="relative flex flex-1 overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-sky-100 via-sky-50 to-white" />
        <div className="pointer-events-none absolute -left-24 top-10 h-72 w-72 rounded-full bg-sky-300/30 blur-3xl" />
        <div className="pointer-events-none absolute -right-16 bottom-0 h-80 w-80 rounded-full bg-navy-800/10 blur-3xl" />

        {hero ? (
          <div className="relative mx-auto flex w-full max-w-6xl flex-col gap-10 px-4 py-12 sm:px-6 lg:flex-row lg:items-center lg:gap-16 lg:px-8 lg:py-16">
            <div className="flex-1">{hero}</div>
            <div className="w-full max-w-md shrink-0">{children}</div>
          </div>
        ) : (
          <div className="relative mx-auto flex w-full max-w-lg flex-col justify-center px-4 py-12 sm:px-6 lg:py-16">
            {children}
          </div>
        )}
      </main>

      <footer className="border-t border-sky-100 bg-navy-950 px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 text-center sm:flex-row sm:text-left">
          <p className="text-sm text-sky-200/80">{t('landing.footer', { year: new Date().getFullYear() })}</p>
          <div className="flex gap-4 text-sm text-sky-300/90">
            <LocalizedLink to="/" className="hover:text-white">
              {t('common.home')}
            </LocalizedLink>
            <LocalizedLink to={current === 'login' ? '/kayit' : '/giris'} className="hover:text-white">
              {current === 'login' ? t('landing.register') : t('landing.login')}
            </LocalizedLink>
          </div>
        </div>
      </footer>
    </div>
  )
}

/** Light form card and its parts, matching the sign-in form. */
export const authLightCardClass =
  'rounded-2xl border border-sky-100 bg-white p-6 shadow-[0_12px_40px_rgba(14,165,233,0.12)] sm:p-7'
export const authLightInputClass =
  'input w-full border-sky-100 bg-sky-50/50 pl-10 focus:border-sky-500 focus:ring-sky-500/20'
export const authLightButtonClass = '!bg-sky-500 hover:!bg-sky-600 focus-visible:!outline-sky-500'

/** Left column of the sign-in look: small label, headline, text and a few points. */
export function AuthHero({
  eyebrow,
  title,
  body,
  points,
}: {
  eyebrow: string
  title: ReactNode
  body: string
  points: string[]
}) {
  return (
    <>
      <p className="text-sm font-semibold uppercase tracking-[0.2em] text-sky-600">{eyebrow}</p>
      <h1 className="mt-3 max-w-xl text-3xl font-bold leading-tight tracking-tight text-navy-900 sm:text-4xl lg:text-5xl">
        {title}
      </h1>
      <p className="mt-5 max-w-lg text-base leading-relaxed text-navy-600">{body}</p>
      <ul className="mt-8 space-y-2 text-sm text-navy-700">
        {points.map((p) => (
          <li key={p} className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
            {p}
          </li>
        ))}
      </ul>
    </>
  )
}
