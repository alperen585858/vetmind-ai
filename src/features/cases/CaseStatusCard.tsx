import { Clock } from 'lucide-react'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { VetCase } from '../../shared/types'
import { formatSlaRemaining, slaHoursForPriority, slaLabelsFromT, slaTone } from '../../shared/lib/reviewSla'

/** Where the case is on the 4-step path (1-based) and whether that step went wrong. */
export function caseProgress(status: VetCase['status']): { step: number; bad: boolean } {
  if (status === 'onaylandi') return { step: 4, bad: false }
  if (status === 'reddedildi') return { step: 3, bad: true }
  if (status === 'uzman_incelemesinde' || status === 'revizyon' || status === 'manuel_inceleme') return { step: 3, bad: false }
  if (status === 'analiz_basarisiz') return { step: 2, bad: true }
  if (status === 'isleniyor' || status === 'ai_analizi') return { step: 2, bad: false }
  if (status === 'iptal') return { step: 1, bad: true }
  return { step: 1, bad: false }
}

const STEP_KEYS = ['sent', 'ai', 'expert', 'ready'] as const

/**
 * One plain card instead of a stepper plus a timer box: a thin 4-part bar, one sentence on
 * what is happening now, and (while a specialist has it) how long the answer may take.
 */
export function CaseStatusCard({ c }: { c: VetCase }) {
  const { t } = useLocale()
  const { step, bad } = caseProgress(c.status)
  const waiting = Boolean(c.reviewDueAt) && (c.status === 'uzman_incelemesinde' || c.status === 'manuel_inceleme')
  const tone = waiting ? slaTone(c.reviewDueAt) : null
  const late = tone === 'overdue' || tone === 'critical'

  return (
    <section className="rounded-2xl border border-slate-200/90 bg-white px-5 py-4" aria-label={t('caseStatusCard.aria')}>
      <ol className="grid grid-cols-4 gap-2">
        {STEP_KEYS.map((key, i) => {
          const n = i + 1
          const done = n < step || (n === step && step === 4)
          const now = n === step && step !== 4
          const bar = done ? 'bg-emerald-500' : now ? (bad ? 'bg-rose-500' : 'bg-amber-400') : 'bg-slate-200'
          return (
            <li key={key} className="min-w-0">
              <span className={`block h-1.5 rounded-full ${bar}`} aria-hidden />
              <span className={`mt-1.5 block truncate text-[11px] ${done || now ? 'font-medium text-navy-900' : 'text-slate-400'}`}>
                {t(`caseStatusCard.step.${key}`)}
              </span>
            </li>
          )
        })}
      </ol>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-sm text-navy-900">{t(`caseStatusCard.now.${c.status}`)}</p>
        {waiting ? (
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
              late ? 'bg-rose-50 text-rose-700' : tone === 'warn' ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-600'
            }`}
          >
            <Clock className="h-3.5 w-3.5" aria-hidden />
            {late
              ? t('caseStatusCard.late', { hours: slaHoursForPriority(c.priority) })
              : t('caseStatusCard.left', { left: formatSlaRemaining(c.reviewDueAt, Date.now(), slaLabelsFromT(t)) })}
          </span>
        ) : null}
      </div>
    </section>
  )
}
