import { HeartPulse } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { ClinicCareQuality } from '../../../shared/api'
import { formatHours } from '../../../shared/lib/formatHours'

/** Share of due follow-ups that got their control study (null when none fell due). */
export function followUpCompliance(q: ClinicCareQuality): number | null {
  return q.follow_ups_due_90d ? q.follow_ups_done_90d / q.follow_ups_due_90d : null
}

export function careQualityEmpty(q: ClinicCareQuality): boolean {
  return !q.critical_30d && !q.critical_open && !q.follow_ups_open && !q.follow_ups_due_90d
}

/** The follow-up list ("Takip listesi") on the same dashboard holds the cases behind a warning. */
function showCareBoard() {
  document.getElementById('care-board')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function Tile({ label, value, note, warn, action }: { label: string; value: string; note: string; warn?: boolean; action?: string }) {
  return (
    <div className="rounded-xl bg-white/80 px-3.5 py-3 ring-1 ring-slate-200/80">
      <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">{label}</p>
      <p className="mt-1 font-display text-2xl font-semibold tabular-nums tracking-tight text-[#102a43]">{value}</p>
      <p className={`mt-1 text-[11px] font-semibold ${warn ? 'text-rose-600' : 'text-slate-500'}`}>{note}</p>
      {warn && action ? (
        <button type="button" onClick={showCareBoard} className="mt-1 text-[11px] font-semibold text-teal-700 hover:underline">
          {action}
        </button>
      ) : null}
    </div>
  )
}

/** Clinic owner dashboard: are urgent results confirmed and follow-up studies done? */
export function CareQualityCard({ quality }: { quality: ClinicCareQuality | null | undefined }) {
  const { t } = useLocale()
  if (!quality || careQualityEmpty(quality)) return null
  const dash = t('common.dash')
  const rate = followUpCompliance(quality)
  return (
    <section
      aria-labelledby="care-quality-title"
      className="vm-fade-up rounded-2xl border border-teal-100 bg-gradient-to-br from-teal-50/60 via-white to-sky-50/50 p-4 shadow-soft"
    >
      <h2 id="care-quality-title" className="flex items-center gap-2 font-display text-base font-semibold text-[#102a43]">
        <HeartPulse className="h-5 w-5 text-teal-600" aria-hidden />
        {t('care.quality.title')}
      </h2>
      <p className="mt-0.5 text-xs text-slate-500">{t('care.quality.hint')}</p>
      <div className="mt-3 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <Tile
          label={t('care.quality.critical')}
          value={String(quality.critical_30d)}
          note={quality.critical_open ? t('care.quality.criticalOpen', { n: quality.critical_open }) : t('care.quality.allRead')}
          warn={quality.critical_open > 0}
          action={t('care.quality.showCases')}
        />
        <Tile
          label={t('care.quality.ackTime')}
          value={quality.critical_ack_median_minutes != null ? formatHours(quality.critical_ack_median_minutes / 60, t) : dash}
          note={t('care.quality.ackTimeNote')}
        />
        <Tile
          label={t('care.quality.openFollowUps')}
          value={String(quality.follow_ups_open)}
          note={quality.follow_ups_overdue ? t('care.quality.overdue', { n: quality.follow_ups_overdue }) : t('care.quality.noneOverdue')}
          warn={quality.follow_ups_overdue > 0}
          action={t('care.quality.showCases')}
        />
        <Tile
          label={t('care.quality.compliance')}
          value={rate != null ? `${Math.round(rate * 100)}%` : dash}
          note={
            quality.follow_ups_due_90d
              ? t('care.quality.complianceNote', { done: quality.follow_ups_done_90d, due: quality.follow_ups_due_90d })
              : t('care.quality.noneDue')
          }
        />
      </div>
    </section>
  )
}
