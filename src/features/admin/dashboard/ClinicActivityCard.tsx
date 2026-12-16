import { useEffect, useState } from 'react'
import { Building2 } from 'lucide-react'
import { listClinicActivity } from '../../../shared/api'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { fmtDate } from '../../../shared/lib/format'
import type { ClinicActivity } from '../../../shared/types'
import { Card } from '../../../shared/ui/Card'

const FIRST_ROWS = 6

const BADGE: Record<ClinicActivity['state'], string> = {
  quiet: 'bg-rose-50 text-rose-700 ring-rose-200',
  slowing: 'bg-amber-50 text-amber-800 ring-amber-200',
  not_started: 'bg-slate-100 text-slate-600 ring-slate-200',
  active: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
}

/** Admin: every clinic against its own previous 30 days; the server puts the ones to call first. */
export function ClinicActivityCard() {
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
    <Card className="vm-fade-up overflow-hidden border-slate-200/70 shadow-soft">
      <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3.5">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
          <Building2 className="h-5 w-5" aria-hidden />
        </span>
        <div>
          <h2 className="font-display text-base font-semibold text-[color:var(--vm-text,#172b4d)]">{t('clinicActivity.title')}</h2>
          <p className="text-xs text-slate-500">
            {failed
              ? t('clinicActivity.failed')
              : attention
                ? t('clinicActivity.attention', { count: attention })
                : t('clinicActivity.allFine')}
          </p>
        </div>
      </div>
      <ul className="divide-y divide-slate-100">
        {shown.map((r) => (
          <li key={r.clinic_id} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[color:var(--vm-text,#172b4d)]">
                <span className="truncate">{r.name || r.clinic_id}</span>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${BADGE[r.state]}`}>
                  {t(`clinicActivity.state.${r.state}`)}
                </span>
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {[
                  r.owner_name,
                  r.last_case_at ? t('clinicActivity.lastCase', { date: fmtDate(r.last_case_at, locale) }) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <div className="shrink-0 text-xs text-slate-500 sm:text-right">
              {r.state === 'not_started' ? null : (
                <p className="text-sm font-semibold tabular-nums text-[color:var(--vm-text,#172b4d)]">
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
          className="w-full border-t border-slate-100 px-4 py-2.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-50/50"
        >
          {all ? t('clinicActivity.showLess') : t('clinicActivity.showAll', { count: rows.length })}
        </button>
      ) : null}
    </Card>
  )
}
