import { CheckCheck, FileCheck2, Loader, Stethoscope } from 'lucide-react'
import type { ReactNode } from 'react'
import { LocalizedLink } from '../../../shared/shell/LocalizedLink'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { AWAITING_REPORT_FILTER } from '../../../shared/lib/caseStatusMap'
import type { OverviewStep } from './vetDashboardStats'

const STEPS: { id: OverviewStep; label: string; hint: string; icon: ReactNode; tone: string; to: string }[] = [
  {
    id: 'preparing',
    label: 'dashboard.stepPreparing',
    hint: 'dashboard.stepPreparingHint',
    icon: <Loader className="h-5 w-5" aria-hidden />,
    tone: 'bg-violet-50 text-violet-600',
    to: `/vakalar?durum=${AWAITING_REPORT_FILTER}`,
  },
  {
    id: 'review',
    label: 'dashboard.stepReview',
    hint: 'dashboard.stepReviewHint',
    icon: <Stethoscope className="h-5 w-5" aria-hidden />,
    tone: 'bg-amber-50 text-amber-600',
    to: `/vakalar?durum=${AWAITING_REPORT_FILTER}`,
  },
  {
    id: 'ready',
    label: 'dashboard.stepReady',
    hint: 'dashboard.stepReadyHint',
    icon: <FileCheck2 className="h-5 w-5" aria-hidden />,
    tone: 'bg-teal-50 text-teal-600',
    to: '/vakalar?durum=onaylandi',
  },
  {
    id: 'shared',
    label: 'dashboard.stepShared',
    hint: 'dashboard.stepSharedHint',
    icon: <CheckCheck className="h-5 w-5" aria-hidden />,
    tone: 'bg-emerald-50 text-emerald-600',
    to: '/vakalar?durum=onaylandi',
  },
]

/** Vet dashboard: one calm overview of where the cases are, from sending to a shared report.
 * ``counts`` null: not loaded (a dash, never a false zero). */
export function VetPipeline({ counts }: { counts: Record<OverviewStep, number> | null }) {
  const { t } = useLocale()

  return (
    <section
      aria-labelledby="vet-overview-title"
      className="vm-steps vm-fade-up rounded-2xl border border-slate-200/80 bg-surface-elevated p-2 shadow-soft"
    >
      <h2 id="vet-overview-title" className="sr-only">
        {t('dashboard.overviewTitle')}
      </h2>
      <ol className="grid grid-cols-2 gap-1 lg:grid-cols-4">
        {STEPS.map((s) => {
          const highlight = s.id === 'ready' && (counts?.ready ?? 0) > 0
          return (
            <li key={s.id} className="min-w-0">
              <LocalizedLink
                to={s.to}
                className={`flex h-full items-center gap-3 rounded-xl px-3 py-3 transition hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 ${
                  highlight ? 'bg-teal-50/70 ring-1 ring-inset ring-teal-100 hover:bg-teal-50' : ''
                }`}
              >
                <span className={`vm-step-icon flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${s.tone}`}>{s.icon}</span>
                <span className="min-w-0">
                  <span className="block font-display text-2xl font-semibold leading-none tabular-nums text-navy-900">
                    {counts ? counts[s.id] : '—'}
                  </span>
                  <span className="mt-1 block text-sm font-medium leading-tight text-slate-700">{t(s.label)}</span>
                  <span className="hidden text-[11px] leading-tight text-slate-400 sm:block">{t(s.hint)}</span>
                </span>
              </LocalizedLink>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
