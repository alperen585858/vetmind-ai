import { useEffect, useState } from 'react'
import { listClinicActivity } from '../../../shared/api'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { fmtDate } from '../../../shared/lib/format'
import type { ClinicActivity } from '../../../shared/types'

const FIRST_ROWS = 6

const BADGE: Record<ClinicActivity['state'], string> = {
  quiet: 'bg-rose-50 text-rose-700 ring-rose-200',
  slowing: 'bg-amber-50 text-amber-800 ring-amber-200',
  not_started: 'bg-slate-100 text-slate-600 ring-slate-200',
  active: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
}

/** Admin: every clinic against its own previous 30 days; the server puts the ones to call first. */
export function ClinicActivityList() {
  const { t, locale, intlLocale } = useLocale()
  const [rows, setRows] = useState<ClinicActivity[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [all, setAll] = useState(false)

  useEffect(() => {
    let live = true
    void listClinicActivity()
      .then((r) => live && setRows(r))
      .catch(() => live && setFailed(true))
    return () => {
      live = false
    }
  }, [])

  if (!failed && !rows?.length) return null
  const attention = rows?.filter((r) => r.state === 'quiet' || r.state === 'slowing').length ?? 0
  const shown = all ? (rows ?? []) : (rows ?? []).slice(0, FIRST_ROWS)

  return (
    <section aria-labelledby="admin-clinics-title">
      <h2 id="admin-clinics-title" className="font-display text-lg font-semibold text-navy-900">
        {t('clinicActivity.title')}
      </h2>
      {failed || attention ? (
        <p className="mt-0.5 text-sm text-slate-600">
          {failed ? t('clinicActivity.failed') : t('clinicActivity.attention', { count: attention })}
        </p>
      ) : null}
      <ul className="divide-y divide-slate-200">
        {shown.map((r) => (
          <li key={r.clinic_id} className="space-y-1 py-3">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-navy-900">
                <span className="truncate">{r.name || r.clinic_id}</span>
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${BADGE[r.state]}`}>
                  {t(`clinicActivity.state.${r.state}`)}
                </span>
              </p>
              <p className="mt-0.5 text-sm text-slate-600">
                {[
                  r.owner_name,
                  r.last_case_at ? t('clinicActivity.lastCase', { date: fmtDate(r.last_case_at, locale) }) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <div className="text-sm text-slate-600">
              {r.state === 'not_started' ? null : (
                <p className="tabular-nums text-navy-900">
                  {t('clinicActivity.cases', { now: r.cases_30d, before: r.cases_prev_30d })}
                </p>
              )}
              {r.reports_30d > 0 && r.avg_report_hours != null && r.on_time_rate != null ? (
                <p>
                  {t('clinicActivity.reports', {
                    hours: r.avg_report_hours.toLocaleString(intlLocale),
                    rate: Math.round(r.on_time_rate * 100),
                  })}
                </p>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {rows && rows.length > FIRST_ROWS ? (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          className="min-h-[44px] text-sm font-medium text-teal-700 hover:underline"
        >
          {all ? t('clinicActivity.showLess') : t('clinicActivity.showAll', { count: rows.length })}
        </button>
      ) : null}
    </section>
  )
}
