import { useLocale } from '../../shared/shell/LocaleContext'
import type { RadiologistPerformance } from '../../shared/api'
import { formatHours } from '../../shared/lib/formatHours'
import { peerAgreement } from '../../shared/lib/peerReviewLib'
import { usePageParts } from '../../shared/shell/PageParts'

/** 14 small bars: reports approved per day (oldest → today). */
function Sparkline({ values }: { values: number[] }) {
  const { t } = useLocale()
  const max = Math.max(1, ...values)
  const w = 6
  const gap = 3
  const h = 28
  return (
    <svg
      viewBox={`0 0 ${values.length * (w + gap) - gap} ${h}`}
      className="h-7 w-[121px] shrink-0"
      role="img"
      aria-label={t('team.perfSparkline', { count: values.reduce((a, b) => a + b, 0) })}
    >
      {values.map((v, i) => {
        const bh = v ? Math.max(3, (v / max) * h) : 2
        return (
          <rect
            key={i}
            x={i * (w + gap)}
            y={h - bh}
            width={w}
            height={bh}
            rx={1.5}
            className={v ? (i === values.length - 1 ? 'fill-teal-600' : 'fill-teal-400') : 'fill-slate-200'}
          />
        )
      })}
    </svg>
  )
}

function rateClass(rate: number | null) {
  if (rate == null) return 'text-slate-400'
  if (rate >= 0.9) return 'text-emerald-600'
  if (rate >= 0.7) return 'text-amber-600'
  return 'text-rose-600'
}

/** Radiologist card on My team: report speed and punctuality over the last 30 days. */
export function RadiologistPerformanceStrip({ perf }: { perf: RadiologistPerformance | undefined }) {
  const { PeerDifferences } = usePageParts()
  const { t } = useLocale()
  const dash = t('common.dash')
  return (
    <div className="mt-3 rounded-2xl bg-gradient-to-r from-slate-50 to-white px-3.5 py-3 ring-1 ring-slate-100">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{t('team.perfTitle')}</p>
      <div className="mt-1.5 flex flex-wrap items-end justify-between gap-3">
        <dl className="grid min-w-[14rem] flex-1 grid-cols-3 gap-2">
          <div>
            <dt className="text-[10px] font-medium text-slate-500">{t('team.perfAvg')}</dt>
            <dd className="font-display text-base font-bold leading-tight tabular-nums text-[#102a43]">
              {perf?.avg_report_hours != null ? formatHours(perf.avg_report_hours, t) : dash}
            </dd>
          </div>
          <div>
            <dt className="text-[10px] font-medium text-slate-500">{t('team.perfOnTime')}</dt>
            <dd className={`font-display text-base font-bold tabular-nums ${rateClass(perf?.on_time_rate ?? null)}`}>
              {perf?.on_time_rate != null ? `${Math.round(perf.on_time_rate * 100)}%` : dash}
            </dd>
          </div>
          <div>
            <dt className="text-[10px] font-medium text-slate-500">{t('team.perfApproved')}</dt>
            <dd className="whitespace-nowrap font-display text-base font-bold tabular-nums text-[#102a43]">{perf?.approved_30d ?? 0}</dd>
          </div>
        </dl>
        <Sparkline values={perf?.daily_approved?.length ? perf.daily_approved : Array(14).fill(0)} />
      </div>
      {perf?.peer_reviewed_90d ? (
        <p className="mt-2 border-t border-slate-100 pt-2 text-xs text-slate-600">
          {t('team.perfPeer', {
            n: perf.peer_reviewed_90d,
            pct: Math.round((peerAgreement(perf.peer_reviewed_90d, perf.peer_minor_90d, perf.peer_major_90d) ?? 0) * 100),
          })}
          {perf.peer_major_90d ? (
            <span className="ml-1.5 font-semibold text-rose-600">{t('team.perfPeerMajor', { n: perf.peer_major_90d })}</span>
          ) : null}
        </p>
      ) : null}
      {perf && (perf.peer_minor_90d ?? 0) + (perf.peer_major_90d ?? 0) > 0 ? (
        <PeerDifferences subject={perf.subject} count={(perf.peer_minor_90d ?? 0) + (perf.peer_major_90d ?? 0)} />
      ) : null}
    </div>
  )
}
