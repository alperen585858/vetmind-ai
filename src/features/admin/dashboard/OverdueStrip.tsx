import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, BellRing, CheckCircle2, ChevronRight, Clock } from 'lucide-react'
import { fetchCaseListCounts, fetchReportsRunningLate } from '../../../shared/api/cases'
import { summaryToVetCase } from '../../../shared/lib/caseMapper'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { useLocalizedNavigate } from '../../../shared/hooks/useLocalizedNavigate'
import { formatSlaRemaining, slaBadgeClass, slaLabelsFromT, slaTone } from '../../../shared/lib/reviewSla'
import { reviewerDisplay } from '../../../shared/lib/reviewer'
import type { VetCase } from '../../../shared/types'
import { SpeciesIcon3D } from '../../../shared/ui/SpeciesIcon3D'
import { OVERDUE_FILTER } from '../../../shared/lib/caseStatusMap'
import { useReviewerReminder } from '../lib/useReviewerReminder'
import { usePageParts } from '../../../shared/shell/PageParts'

const MAX_ROWS = 5

type Late = { rows: VetCase[]; total: number; overdue: number }

/**
 * Clinic owner dashboard: late reports first, then the ones due within 12 h, each with a reminder.
 * Asked from the server over every visible case (#368), not the browser's copy of the list.
 */
export function OverdueStrip() {
  const { ReassignReviewer } = usePageParts()
  const { t } = useLocale()
  const nav = useLocalizedNavigate()
  const { remind, stateOf } = useReviewerReminder()
  const [late, setLate] = useState<Late | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((n) => n + 1), [])

  useEffect(() => {
    const c = new AbortController()
    Promise.all([fetchReportsRunningLate(MAX_ROWS, c.signal), fetchCaseListCounts(c.signal)])
      .then(([page, counts]) =>
        setLate({ rows: page.items.map(summaryToVetCase), total: page.total, overdue: Math.min(counts.overdue, page.total) }),
      )
      .catch(() => {
        // Nothing to show rather than a wrong "nothing is late": the strip stays away.
        if (!c.signal.aborted) setLate(null)
      })
    return () => c.abort()
  }, [tick])

  if (!late) return null
  const { rows, total, overdue } = late
  const dueSoon = total - overdue

  if (!total) {
    return (
      <div className="vm-fade-up flex items-center gap-3 rounded-2xl border border-emerald-200/80 bg-gradient-to-r from-emerald-50 via-white to-white px-4 py-3 shadow-soft">
        <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" aria-hidden />
        <p className="text-sm font-medium text-emerald-900">{t('dashboard.overdueNone')}</p>
      </div>
    )
  }

  return (
    <section
      aria-labelledby="overdue-strip-title"
      className={`vm-fade-up overflow-hidden rounded-2xl border shadow-soft ${
        overdue ? 'border-rose-200 bg-gradient-to-br from-rose-50 via-white to-white' : 'border-amber-200 bg-gradient-to-br from-amber-50 via-white to-white'
      }`}
    >
      <div className="flex flex-col gap-2 px-4 pt-4 sm:flex-row sm:items-center sm:justify-between">
        <h2 id="overdue-strip-title" className="flex items-center gap-2.5 font-display text-base font-semibold text-[#102a43]">
          <span
            className={`flex h-9 w-9 items-center justify-center rounded-xl ${overdue ? 'bg-rose-100 text-rose-600' : 'bg-amber-100 text-amber-700'}`}
          >
            <AlertTriangle className="h-5 w-5" aria-hidden />
          </span>
          <span>
            {overdue ? t('dashboard.overdueTitle', { count: overdue }) : t('dashboard.dueSoonTitle', { count: dueSoon })}
            {overdue && dueSoon ? (
              <span className="ml-1.5 text-sm font-medium text-amber-700">· {t('dashboard.overdueAlsoSoon', { count: dueSoon })}</span>
            ) : null}
          </span>
        </h2>
        <button
          type="button"
          onClick={() => nav(`/vakalar?durum=${OVERDUE_FILTER}`)}
          className="inline-flex items-center gap-1 self-start text-sm font-semibold text-rose-700 hover:underline sm:self-auto"
        >
          {t('dashboard.overdueViewAll')}
          <ChevronRight className="h-4 w-4" aria-hidden />
        </button>
      </div>

      <ul className="mt-3 divide-y divide-slate-100 border-t border-slate-100 bg-white/70">
        {rows.map((c) => {
          const reviewer = c.assignedReviewerId ? reviewerDisplay(c, t) : null
          const state = stateOf(c.id)
          return (
            <li key={c.id} className="flex items-center gap-3 px-4 py-2.5">
              <button
                type="button"
                onClick={() => nav(`/vakalar/${c.id}`)}
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-sky-50 to-slate-100 ring-1 ring-slate-200" aria-hidden>
                  <SpeciesIcon3D species={c.patient.species} size={28} />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-slate-900">{c.patient.name}</span>
                  <span className="block truncate text-xs text-slate-500">
                    {reviewer ? t('dashboard.overdueRadiologist', { name: reviewer }) : t('dashboard.overdueUnassigned')}
                  </span>
                </span>
              </button>
              <span
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${slaBadgeClass(slaTone(c.reviewDueAt))}`}
              >
                <Clock className="h-3 w-3" aria-hidden />
                {formatSlaRemaining(c.reviewDueAt, Date.now(), slaLabelsFromT(t))}
              </span>
              <ReassignReviewer caseId={c.backendCaseId || c.id} currentId={c.assignedReviewerId} compact onDone={reload} />
              {reviewer ? (
                <button
                  type="button"
                  onClick={() => void remind(c, reviewer)}
                  disabled={state !== 'idle'}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ring-inset transition disabled:cursor-default ${
                    state === 'sent'
                      ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                      : 'bg-white text-amber-700 ring-amber-300 hover:bg-amber-50 disabled:opacity-50'
                  }`}
                >
                  <BellRing className="h-3.5 w-3.5" aria-hidden />
                  <span className="hidden sm:inline">{state === 'sent' ? t('team.reminded') : t('dashboard.remindShort')}</span>
                </button>
              ) : null}
            </li>
          )
        })}
      </ul>
      {total > rows.length ? (
        <p className="border-t border-slate-100 bg-white/70 px-4 py-2 text-xs text-slate-500">
          {t('team.moreCases', { count: total - rows.length })}
        </p>
      ) : null}
    </section>
  )
}
