import type { ReactNode } from 'react'
import { useLocale } from '../shell/LocaleContext'

/** "27.11.2026 Cuma" for the top-left corner of the welcome card. */
function formatToday(intlLocale: string, d = new Date()) {
  const date = d.toLocaleDateString(intlLocale, { day: '2-digit', month: '2-digit', year: 'numeric' })
  const weekday = d.toLocaleDateString(intlLocale, { weekday: 'long' })
  return `${date} ${weekday}`
}

/** Top of a home page: the day, a greeting, one sentence on how things stand and the main buttons. */
export function WelcomeHero({ name, children, actions }: { name: string; children: ReactNode; actions: ReactNode }) {
  const { t, intlLocale } = useLocale()
  return (
    <div className="vm-hero relative overflow-hidden rounded-[1.5rem] bg-[color:var(--vm-midnight,#0b1728)] text-white shadow-[0_20px_50px_-28px_rgba(11,23,40,0.55)]">
      <div
        aria-hidden
        className="vm-hero-glow pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_15%_0%,rgba(45,212,191,0.35),transparent_50%),radial-gradient(ellipse_at_100%_80%,rgba(14,165,233,0.2),transparent_45%)]"
      />
      {/* Photo fades into the card — mask avoids a hard vertical seam */}
      <div
        className="vm-hero-photo pointer-events-none absolute inset-y-0 right-0 hidden w-[52%] max-w-[380px] sm:block [mask-image:linear-gradient(to_right,transparent_0%,rgba(0,0,0,0.55)_28%,black_52%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,rgba(0,0,0,0.55)_28%,black_52%)]"
        aria-hidden
      >
        <img src="/dashboard-hero-dog.jpg" alt="" className="h-full w-full scale-[1.06] object-cover object-[58%_12%] opacity-90" />
        <div className="vm-hero-glow absolute inset-0 bg-gradient-to-r from-[color:var(--vm-midnight,#0b1728)] via-[color:var(--vm-midnight,#0b1728)]/55 to-transparent" />
      </div>
      <div className="vm-hero-text relative flex min-h-[188px] items-center p-5 sm:p-7">
        <div className="min-w-0 sm:max-w-[60%]">
          <p className="text-xs font-semibold tabular-nums tracking-wide text-teal-300/90">{formatToday(intlLocale)}</p>
          <p className="mt-1 font-display text-xl font-bold tracking-tight sm:text-[1.7rem]">{t('dashboard.welcomeNamed', { name })}</p>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-slate-300">{children}</p>
          <div className="mt-4 flex flex-wrap gap-2">{actions}</div>
        </div>
      </div>
    </div>
  )
}
