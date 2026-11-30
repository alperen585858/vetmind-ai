import type { ReactNode } from 'react'
import { ArrowDownRight, ArrowUpRight, CalendarDays, Minus } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { ClinicInsights } from '../../../shared/api'
import { formatHours } from '../../../shared/lib/formatHours'

type Better = 'up' | 'down'

function Delta({ now, before, better, format }: { now: number | null; before: number | null; better: Better; format: (v: number) => string }) {
  const { t } = useLocale()
  if (now == null || before == null) return <span className="text-[11px] text-slate-400">{t('dashboard.weekNoCompare')}</span>
  const diff = now - before
  if (Math.abs(diff) < 1e-9) {
    return (
      <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-slate-500">
        <Minus className="h-3 w-3" aria-hidden /> {t('dashboard.weekSame')}
      </span>
    )
  }
  const good = better === 'up' ? diff > 0 : diff < 0
  const Icon = diff > 0 ? ArrowUpRight : ArrowDownRight
  return (
    <span className={`inline-flex items-center gap-0.5 text-[11px] font-semibold ${good ? 'text-emerald-600' : 'text-rose-600'}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {diff > 0 ? '+' : '−'}
      {format(Math.abs(diff))} {t('dashboard.weekVsLast')}
    </span>
  )
}

function Tile({ label, value, delta }: { label: string; value: string; delta: ReactNode }) {
  return (
    <div className="rounded-xl bg-white/80 px-3.5 py-3 ring-1 ring-slate-200/80">
      <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">{label}</p>
      <p className="mt-1 font-display text-2xl font-semibold tabular-nums tracking-tight text-[#102a43]">{value}</p>
      <div className="mt-1">{delta}</div>
    </div>
  )
}

/** Clinic owner dashboard: this week against last week. */
export function WeeklySummaryCard({ insights }: { insights: ClinicInsights | null }) {
  const { t } = useLocale()
  const dash = t('common.dash')
  const w = insights?.weekly.this_week
  const p = insights?.weekly.last_week
  const pct = (v: number) => `${Math.round(v * 100)}%`
  const hours = (v: number) => formatHours(v, t)
  return (
    <section
      aria-labelledby="weekly-summary-title"
      className="vm-fade-up rounded-2xl border border-indigo-100 bg-gradient-to-br from-indigo-50/70 via-white to-sky-50/60 p-4 shadow-soft"
    >
      <h2 id="weekly-summary-title" className="flex items-center gap-2 font-display text-base font-semibold text-[#102a43]">
        <CalendarDays className="h-5 w-5 text-indigo-600" aria-hidden />
        {t('dashboard.weekTitle')}
      </h2>
      <p className="mt-0.5 text-xs text-slate-500">{t('dashboard.weekHint')}</p>
      <div className="mt-3 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <Tile
          label={t('dashboard.weekCases')}
          value={w ? String(w.cases_created) : dash}
          delta={<Delta now={w?.cases_created ?? null} before={p?.cases_created ?? null} better="up" format={(v) => String(v)} />}
        />
        <Tile
          label={t('dashboard.weekApproved')}
          value={w ? String(w.reports_approved) : dash}
          delta={<Delta now={w?.reports_approved ?? null} before={p?.reports_approved ?? null} better="up" format={(v) => String(v)} />}
        />
        <Tile
          label={t('dashboard.weekAvgTime')}
          value={w?.avg_report_hours != null ? hours(w.avg_report_hours) : dash}
          delta={<Delta now={w?.avg_report_hours ?? null} before={p?.avg_report_hours ?? null} better="down" format={hours} />}
        />
        <Tile
          label={t('dashboard.weekOnTime')}
          value={w?.on_time_rate != null ? pct(w.on_time_rate) : dash}
          delta={<Delta now={w?.on_time_rate ?? null} before={p?.on_time_rate ?? null} better="up" format={(v) => `${Math.round(v * 100)} ${t('dashboard.weekPoints')}`} />}
        />
      </div>
    </section>
  )
}
