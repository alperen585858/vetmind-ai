import { useMemo } from 'react'
import { Area, AreaChart, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Card } from '../../../shared/ui/Card'
import { SpeciesIcon3D } from '../../../shared/ui/SpeciesIcon3D'
import { localDay, wholePercents, type SpeciesKey } from './vetDashboardStats'

const TOOLTIP_STYLE = { borderRadius: 12, border: '1px solid #e2e8f0', fontSize: 12, boxShadow: '0 8px 24px -12px rgba(15,23,42,0.25)' }

/** Cases sent per week, last 8 weeks: one teal area, the total as the headline. ``weeks`` null: not loaded. */
export function CaseFlowChart({ weeks }: { weeks: { start: string; count: number }[] | null }) {
  const { t, intlLocale } = useLocale()
  const data = useMemo(
    () =>
      (weeks ?? []).map((w) => ({
        label: localDay(w.start).toLocaleDateString(intlLocale, { day: 'numeric', month: 'short' }),
        count: w.count,
      })),
    [weeks, intlLocale],
  )
  const total = data.reduce((n, d) => n + d.count, 0)

  return (
    <Card className="vm-fade-up flex flex-col p-5">
      <p className="text-sm font-medium text-slate-500">{t('dashboard.flowTitle')}</p>
      <p className="mt-1 font-display text-3xl font-semibold tabular-nums text-navy-900">
        {weeks ? total : '—'}
        <span className="ml-2 text-sm font-normal text-slate-400">{t('dashboard.flowUnit')}</span>
      </p>
      <div className="mt-3 h-40">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 6, right: 6, left: 6, bottom: 0 }}>
            <defs>
              <linearGradient id="vetFlowFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#0D9488" stopOpacity={0.28} />
                <stop offset="100%" stopColor="#0D9488" stopOpacity={0} />
              </linearGradient>
            </defs>
            <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={16} />
            <Tooltip
              contentStyle={TOOLTIP_STYLE}
              labelStyle={{ color: '#64748b' }}
              cursor={{ stroke: '#cbd5e1', strokeDasharray: '3 3' }}
              formatter={(v) => [Number(v), t('dashboard.flowTooltip')]}
            />
            <Area
              type="monotone"
              dataKey="count"
              stroke="#0D9488"
              strokeWidth={2}
              fill="url(#vetFlowFill)"
              dot={false}
              activeDot={{ r: 5, stroke: '#fff', strokeWidth: 2 }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}

const SPECIES: { key: SpeciesKey; label: string; color: string; icon: string }[] = [
  { key: 'dog', label: 'species.dog', color: '#0D9488', icon: 'Köpek' },
  { key: 'cat', label: 'species.cat', color: '#D97706', icon: 'Kedi' },
  { key: 'other', label: 'species.other', color: '#6366F1', icon: 'Diğer' },
]

/** Donut of patients by species, total in the middle, animal icons in the legend. */
export function SpeciesMixCard({ mix }: { mix: Record<SpeciesKey, number> | null }) {
  const { t } = useLocale()
  const rows = SPECIES.map((s) => ({ ...s, name: t(s.label), value: mix?.[s.key] ?? 0 })).filter((r) => r.value > 0)
  const total = rows.reduce((n, r) => n + r.value, 0)
  const percents = wholePercents(rows.map((r) => r.value))

  return (
    <Card className="vm-fade-up flex flex-col p-5">
      <p className="text-sm font-medium text-slate-500">{t('dashboard.speciesTitle')}</p>
      {total === 0 ? (
        <p className="flex flex-1 items-center justify-center py-10 text-sm text-slate-400">
          {mix ? t('dashboard.recentCasesEmpty') : '—'}
        </p>
      ) : (
        <div className="mt-2 flex flex-1 items-center gap-3 sm:gap-4">
          <div className="relative h-28 w-28 shrink-0 sm:h-36 sm:w-36">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={rows} dataKey="value" nameKey="name" innerRadius="70%" outerRadius="98%" paddingAngle={3} cornerRadius={4} stroke="none">
                  {rows.map((r) => (
                    <Cell key={r.key} fill={r.color} />
                  ))}
                </Pie>
                <Tooltip contentStyle={TOOLTIP_STYLE} />
              </PieChart>
            </ResponsiveContainer>
            <span className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="font-display text-2xl font-semibold tabular-nums text-navy-900">{total}</span>
              <span className="text-[11px] text-slate-400">{t('dashboard.speciesUnit')}</span>
            </span>
          </div>
          <ul className="min-w-0 flex-1 space-y-2.5">
            {rows.map((r, i) => (
              <li key={r.key} className="flex items-center gap-2.5">
                <SpeciesIcon3D species={r.icon} size={28} />
                <span className="min-w-0 flex-1 truncate text-sm text-slate-600">{r.name}</span>
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: r.color }} aria-hidden />
                <span className="w-8 text-right text-sm font-semibold tabular-nums text-navy-900">{percents[i]}%</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  )
}
