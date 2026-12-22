import { useEffect, useState } from 'react'
import { Clock } from 'lucide-react'
import { getUsualReportTime, type UsualReportTime } from '../../shared/api'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { TranslateFn } from '../../i18n'
import type { VetCase } from '../../shared/types'
import { priorityToBackend } from '../../shared/lib/caseMapper'
import { formatSlaRemaining, slaHoursForCase, slaLabelsFromT, slaTone } from '../../shared/lib/reviewSla'
import { statusSentenceKey } from './lib/reviewProgress'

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

/** "Usually ready in about 5 hours, most within 9"; one figure when both are the same. */
export function usualTimeText(u: UsualReportTime, t: TranslateFn): string {
  const key = u.most_hours > u.usual_hours ? 'usual' : 'usualSame'
  return t(`caseStatusCard.${key}`, { usual: u.usual_hours, most: u.most_hours })
}

const STEP_KEYS = ['sent', 'ai', 'expert', 'ready'] as const

/**
 * One plain card instead of a stepper plus a timer box: a thin 4-part bar, one sentence on
 * what is happening now, and (while a specialist has it) how long the answer may take.
 */
export function CaseStatusCard({ c, onAsk }: { c: VetCase; onAsk?: () => void }) {
  const { t } = useLocale()
  const { step, bad } = caseProgress(c.status)
  const waiting = Boolean(c.reviewDueAt) && (c.status === 'uzman_incelemesinde' || c.status === 'manuel_inceleme')
  const tone = waiting ? slaTone(c.reviewDueAt) : null
  const late = tone === 'overdue'
  const [usual, setUsual] = useState<UsualReportTime | null>(null)
  // Past figures say nothing helpful once this case itself is late.
  const askUsual = waiting && !late && Boolean(c.backendCaseId)

  useEffect(() => {
    setUsual(null)
    if (!askUsual) return
    const ctrl = new AbortController()
    getUsualReportTime(priorityToBackend(c.priority), ctrl.signal)
      .then((u) => {
        if (!ctrl.signal.aborted) setUsual(u)
      })
      .catch(() => undefined) // an extra: without it the card reads as before
    return () => ctrl.abort()
  }, [askUsual, c.priority])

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
        <p className="text-sm text-navy-900">{t(`caseStatusCard.now.${statusSentenceKey(c)}`)}</p>
        {waiting ? (
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
              late || tone === 'critical' ? 'bg-rose-50 text-rose-700' : tone === 'warn' ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-600'
            }`}
          >
            <Clock className="h-3.5 w-3.5" aria-hidden />
            {late
              ? t('caseStatusCard.late', { hours: slaHoursForCase(c) })
              : t('caseStatusCard.left', { left: formatSlaRemaining(c.reviewDueAt, Date.now(), slaLabelsFromT(t)) })}
          </span>
        ) : null}
      </div>
      {late && onAsk ? (
        <p className="mt-2 text-sm text-slate-600">
          {t('caseStatusCard.lateAskHint')}{' '}
          <button type="button" onClick={onAsk} className="font-medium text-vet-turquoise underline-offset-2 hover:underline">
            {t('caseStatusCard.lateAsk')}
          </button>
        </p>
      ) : null}
      {usual && askUsual ? (
        <p className="mt-1.5 text-xs text-slate-500" title={t('caseStatusCard.usualHint', { n: usual.reports })}>
          {usualTimeText(usual, t)}
        </p>
      ) : null}
    </section>
  )
}
