import { useEffect, useState } from 'react'
import { Building2 } from 'lucide-react'
import { listClinicActivity } from '../../../shared/api'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { fmtDate } from '../../../shared/lib/format'
import type { ClinicActivity } from '../../../shared/types'
import { Card } from '../../../shared/ui/Card'

const FIRST_ROWS = 6

const STATE_TEXT: Record<ClinicActivity['state'], string> = {
  quiet: 'text-rose-700',
  slowing: 'text-amber-800',
  not_started: 'text-slate-600',
  active: 'text-emerald-800',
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
    <Card className="overflow-hidden">
      <div className="border-b border-slate-200 px-5 py-4">
        <h2 className="font-display text-lg font-bold text-navy-900">{t('clinicActivity.title')}</h2>
        {failed || attention ? (
          <p className="mt-0.5 text-sm text-slate-600">
            {failed ? t('clinicActivity.failed') : t('clinicActivity.attention', { count: attention })}
          </p>
        ) : null}
      </div>
      <ul className="divide-y divide-slate-200">
        {shown.map((r) => (
          <li key={r.clinic_id} className="flex items-center gap-4 px-5 py-3 text-sm">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-100 text-teal-800">
              <Building2 className="h-5 w-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-navy-900">{r.name || r.clinic_id}</p>
              <p className="text-slate-600">
                {[r.owner_name, r.last_case_at ? t('clinicActivity.lastCase', { date: fmtDate(r.last_case_at, locale) }) : null]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {r.state === 'not_started' ? null : (
                <p className="tabular-nums text-slate-600">
                  {t('clinicActivity.cases', { now: r.cases_30d, before: r.cases_prev_30d })}
                </p>
              )}
              {r.reports_30d > 0 && r.avg_report_hours != null && r.on_time_rate != null ? (
                <p className="text-slate-600">
                  {t('clinicActivity.reports', {
                    hours: r.avg_report_hours.toLocaleString(intlLocale),
                    rate: Math.round(r.on_time_rate * 100),
                  })}
                </p>
              ) : null}
            </div>
            <span className={`shrink-0 font-medium ${STATE_TEXT[r.state]}`}>{t(`clinicActivity.state.${r.state}`)}</span>
          </li>
        ))}
      </ul>
      {rows && rows.length > FIRST_ROWS ? (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          className="min-h-[44px] w-full border-t border-slate-200 px-5 text-left text-sm font-semibold text-teal-700 hover:underline"
        >
          {all ? t('clinicActivity.showLess') : t('clinicActivity.showAll', { count: rows.length })}
        </button>
      ) : null}
    </Card>
  )
}
