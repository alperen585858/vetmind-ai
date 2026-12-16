import { CheckCircle2, ChevronRight, Circle } from 'lucide-react'
import { LocalizedLink } from '../../../shared/shell/LocalizedLink'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { BackendClinicStats } from '../../../shared/types'
import { firstSteps } from '../lib/firstSteps'

/** New clinic: what is left until the first report. Gone once every step is done. */
export function FirstStepsCard({ stats }: { stats: BackendClinicStats | null }) {
  const { t } = useLocale()
  if (!stats) return null
  const steps = firstSteps(stats)
  if (steps.every((s) => s.done)) return null

  return (
    <section
      aria-labelledby="first-steps-title"
      className="vm-fade-up rounded-2xl border border-indigo-100 bg-gradient-to-br from-indigo-50 via-white to-white p-4 shadow-soft"
    >
      <h2 id="first-steps-title" className="font-display text-base font-semibold text-[#102a43]">
        {t('firstSteps.title')}
      </h2>
      <ol className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {steps.map((s) => (
          <li key={s.key}>
            {s.done ? (
              <p className="flex h-full items-center gap-2.5 rounded-xl bg-white/60 px-3 py-3 text-sm text-slate-400">
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" aria-hidden />
                <span>
                  {t(`firstSteps.${s.key}`)} <span className="sr-only">({t('firstSteps.done')})</span>
                </span>
              </p>
            ) : s.to === null ? (
              <p className="flex h-full items-center gap-2.5 rounded-xl bg-white px-3 py-3 text-sm font-semibold text-[#102a43] ring-1 ring-indigo-100">
                <Circle className="h-5 w-5 shrink-0 text-indigo-300" aria-hidden />
                <span>{t(`firstSteps.${s.key}`)}</span>
              </p>
            ) : (
              <LocalizedLink
                to={s.to}
                className="flex h-full items-center gap-2.5 rounded-xl bg-white px-3 py-3 text-sm font-semibold text-[#102a43] ring-1 ring-indigo-100 transition hover:ring-indigo-300"
              >
                <Circle className="h-5 w-5 shrink-0 text-indigo-300" aria-hidden />
                <span className="flex-1">{t(`firstSteps.${s.key}`)}</span>
                <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" aria-hidden />
              </LocalizedLink>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}
