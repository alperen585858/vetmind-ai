import { useEffect, useState, type ReactNode } from 'react'
import { Clock, Coins, Cpu, Zap } from 'lucide-react'
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts'
import { fetchLlmUsage, type LlmUsageSummary } from '../../shared/api'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Card, CardHeader } from '../../shared/ui/Card'

const INPUT_COLOR = '#0D9488'
const OUTPUT_COLOR = '#6366F1'
const TOOLTIP_STYLE = { borderRadius: 12, border: '1px solid #e2e8f0', fontSize: 12, boxShadow: '0 8px 24px -12px rgba(15,23,42,0.25)' }

/** AI Mimarisi page: how many tokens the models used, how long calls take and what they cost. */
export function LlmUsageCard() {
  const { t, intlLocale } = useLocale()
  const [data, setData] = useState<LlmUsageSummary | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    void fetchLlmUsage()
      .then(setData)
      .catch(() => setFailed(true))
  }, [])

  const compact = new Intl.NumberFormat(intlLocale, { notation: 'compact', maximumFractionDigits: 1 })
  const usd = new Intl.NumberFormat(intlLocale, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })
  const tokens = (n: { input_tokens: number; output_tokens: number }) => n.input_tokens + n.output_tokens
  const cost = (v: number | null) => (v === null ? '—' : usd.format(v))
  const seconds = (ms: number) => t('architecture.usageSeconds', { v: (ms / 1000).toLocaleString(intlLocale, { maximumFractionDigits: 1 }) })

  const daily = (data?.daily ?? []).map((d) => ({
    label: new Date(`${d.date}T00:00:00`).toLocaleDateString(intlLocale, { day: 'numeric', month: 'short' }),
    input: d.input_tokens,
    output: d.output_tokens,
  }))

  return (
    <Card className="mt-4">
      <CardHeader title={t('architecture.usageTitle')} subtitle={t('architecture.usageHint')} icon={<Cpu className="h-5 w-5" />} />
      <div className="space-y-5 px-5 pb-5">
        {failed ? (
          <p className="text-sm text-rose-700">{t('architecture.usageLoadFail')}</p>
        ) : !data ? (
          <p className="text-sm text-slate-500">{t('architecture.loading')}</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat icon={<Zap className="h-4 w-4" />} label={t('architecture.usageToday')} value={compact.format(tokens(data.today))} hint={t('architecture.usageCalls', { n: data.today.calls })} />
              <Stat icon={<Cpu className="h-4 w-4" />} label={t('architecture.usageWeek')} value={compact.format(tokens(data.week))} hint={t('architecture.usageCalls', { n: data.week.calls })} />
              <Stat
                icon={<Coins className="h-4 w-4" />}
                label={t('architecture.usageCost')}
                value={cost(data.week.cost_usd)}
                hint={data.pricing_configured ? t('architecture.usageCostToday', { v: cost(data.today.cost_usd) }) : t('architecture.usageNoPrice')}
              />
              <Stat
                icon={<Clock className="h-4 w-4" />}
                label={t('architecture.usageAvgTime')}
                value={seconds(data.avg_duration_ms)}
                hint={t('architecture.usageFailRate', { p: Math.round(data.failure_rate * 100) })}
                warn={data.failure_rate >= 0.1}
              />
            </div>

            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-slate-600">{t('architecture.usageDaily')}</p>
                <span className="flex items-center gap-4 text-xs text-slate-500">
                  <Legend color={INPUT_COLOR} label={t('architecture.usageInput')} />
                  <Legend color={OUTPUT_COLOR} label={t('architecture.usageOutput')} />
                </span>
              </div>
              <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={daily} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={12} />
                    <Tooltip
                      contentStyle={TOOLTIP_STYLE}
                      cursor={{ fill: 'rgba(148,163,184,0.12)' }}
                      formatter={(v: number, key: string) => [compact.format(v), key === 'input' ? t('architecture.usageInput') : t('architecture.usageOutput')]}
                    />
                    <Bar dataKey="input" stackId="t" fill={INPUT_COLOR} stroke="#fff" strokeWidth={1} />
                    <Bar dataKey="output" stackId="t" fill={OUTPUT_COLOR} stroke="#fff" strokeWidth={1} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {data.models.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-xs text-slate-400">
                      <th className="py-2 pr-3 font-medium">{t('architecture.usageModel')}</th>
                      <th className="py-2 pr-3 text-right font-medium">{t('architecture.usageCallsCol')}</th>
                      <th className="py-2 pr-3 text-right font-medium">{t('architecture.usageTokensCol')}</th>
                      <th className="py-2 pr-3 text-right font-medium">{t('architecture.usageAvgTime')}</th>
                      <th className="py-2 text-right font-medium">{t('architecture.usageCost')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {data.models.map((m) => (
                      <tr key={`${m.kind}-${m.model}`}>
                        <td className="py-2.5 pr-3">
                          <span className="block font-medium text-navy-900">{m.model}</span>
                          <span className="text-xs text-slate-500">
                            {m.kind === 'vision' ? t('architecture.usageKindVision') : t('architecture.usageKindReport')} · {m.provider}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-right tabular-nums">{m.calls}</td>
                        <td className="py-2.5 pr-3 text-right tabular-nums">{compact.format(tokens(m))}</td>
                        <td className="py-2.5 pr-3 text-right tabular-nums">{seconds(m.avg_duration_ms)}</td>
                        <td className="py-2.5 text-right tabular-nums">{cost(m.cost_usd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-slate-500">{t('architecture.usageEmpty')}</p>
            )}
          </>
        )}
      </div>
    </Card>
  )
}

function Stat({ icon, label, value, hint, warn }: { icon: ReactNode; label: string; value: string; hint: string; warn?: boolean }) {
  return (
    <div className="rounded-xl bg-slate-50/80 px-4 py-3">
      <p className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
        <span className="text-teal-600">{icon}</span>
        {label}
      </p>
      <p className="mt-1 font-display text-2xl font-semibold tabular-nums text-navy-900">{value}</p>
      <p className={`text-[11px] ${warn ? 'font-semibold text-rose-600' : 'text-slate-400'}`}>{hint}</p>
    </div>
  )
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} aria-hidden />
      {label}
    </span>
  )
}
