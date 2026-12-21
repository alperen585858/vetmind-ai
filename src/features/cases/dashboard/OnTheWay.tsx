import { useLocale } from '../../../shared/shell/LocaleContext'
import { LocalizedLink } from '../../../shared/shell/LocalizedLink'
import { PriorityBadge } from '../../../shared/ui/StatusBadge'
import { formatSlaRemaining, slaLabelsFromT, slaTone } from '../../../shared/lib/reviewSla'
import { reviewerDisplay } from '../../../shared/lib/reviewer'
import type { VetCase } from '../../../shared/types'
import { caseProgress } from '../CaseStatusCard'
import { waitingText } from './vetDashboardStats'

/** Reports the vet is waiting for: who has it and how long it may still take. */
export function OnTheWay({ cases }: { cases: VetCase[] }) {
  const { t } = useLocale()
  if (!cases.length) return <p className="py-3 text-sm text-slate-600">{t('dashboard.onTheWayEmpty')}</p>
  return (
    <ul className="divide-y divide-slate-200">
      {cases.map((c) => {
        const { step } = caseProgress(c.status)
        const { key, reader } = waitingText(c)
        const late = slaTone(c.reviewDueAt) === 'overdue'
        return (
          <li key={c.id}>
            <LocalizedLink to={`/vakalar/${c.id}`} className="block rounded-lg py-3 hover:bg-slate-100/60">
              <span className="flex items-baseline justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-display text-base font-semibold text-navy-900">{c.patient.name}</span>
                  {c.priority !== 'Normal' ? <PriorityBadge priority={c.priority} /> : null}
                </span>
                {c.reviewDueAt ? (
                  <span className={`shrink-0 text-sm font-semibold tabular-nums ${late ? 'text-rose-700' : 'text-navy-900'}`}>
                    {formatSlaRemaining(c.reviewDueAt, Date.now(), slaLabelsFromT(t))}
                  </span>
                ) : null}
              </span>
              <span className="vm-way-bars mt-2 grid grid-cols-4 gap-1" aria-hidden>
                {[1, 2, 3, 4].map((n) => (
                  <span key={n} className={`h-1.5 rounded-full ${n < step ? 'bg-teal-600' : n === step ? 'bg-teal-300' : 'bg-slate-200'}`} />
                ))}
              </span>
              <span className="mt-2 block text-sm text-slate-600">{t(key, reader ? { name: reviewerDisplay(c, t) } : undefined)}</span>
            </LocalizedLink>
          </li>
        )
      })}
    </ul>
  )
}
