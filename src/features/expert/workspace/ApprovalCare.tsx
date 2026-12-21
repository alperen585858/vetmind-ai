import { AlertOctagon, CalendarClock } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'

/**
 * What a radiologist can attach to an approval besides the report itself: an urgent result
 * the referring vet must confirm, and a recommended follow-up study.
 */
export type ApprovalCare = {
  critical: boolean
  criticalNote: string
  followUpWeeks: number | null
  followUpReason: string
}

export const EMPTY_APPROVAL_CARE: ApprovalCare = { critical: false, criticalNote: '', followUpWeeks: null, followUpReason: '' }

export const FOLLOW_UP_CHOICES = [1, 2, 4, 6, 8, 12, 26] as const

/**
 * The one-click "add the re-check the report mentions": takes the interval, and the report's own
 * sentence as the reason unless the specialist already wrote one. They can still edit it.
 */
export function withRecheck(care: ApprovalCare, recheck: { weeks: number; sentence: string }): ApprovalCare {
  const reason = care.followUpReason.trim() ? care.followUpReason : recheck.sentence.trim().slice(0, 300)
  return { ...care, followUpWeeks: recheck.weeks, followUpReason: reason }
}

/** Approval can go ahead unless "critical" is ticked without saying what is critical. */
export function approvalCareReady(care: ApprovalCare): boolean {
  return !care.critical || care.criticalNote.trim().length > 0
}

/** Extra fields for POST /review (action approve); empty when nothing was chosen. */
export function approvalCarePayload(care: ApprovalCare): {
  critical_note?: string
  follow_up_weeks?: number
  follow_up_reason?: string
} {
  const out: { critical_note?: string; follow_up_weeks?: number; follow_up_reason?: string } = {}
  const note = care.criticalNote.trim()
  if (care.critical && note) out.critical_note = note.slice(0, 500)
  if (care.followUpWeeks) {
    out.follow_up_weeks = care.followUpWeeks
    const reason = care.followUpReason.trim()
    if (reason) out.follow_up_reason = reason.slice(0, 300)
  }
  return out
}

export function ApprovalCareFields({
  care,
  onChange,
  recheck = null,
}: {
  care: ApprovalCare
  onChange: (next: ApprovalCare) => void
  /** An interval the report itself names; offered while no reminder is chosen. */
  recheck?: { weeks: number; sentence: string } | null
}) {
  const { t } = useLocale()
  const inWeeks = (w: number) => (w === 26 ? t('care.approve.sixMonths') : t('care.approve.weeks', { n: w }))
  const choices: number[] = [...FOLLOW_UP_CHOICES]
  if (care.followUpWeeks && !choices.includes(care.followUpWeeks)) choices.push(care.followUpWeeks)
  choices.sort((a, b) => a - b)
  const field =
    'mt-1 block w-full rounded-lg border-0 px-3 py-2 text-sm text-slate-900 ring-1 ring-slate-200 focus:ring-2 focus:ring-teal-400'
  return (
    <div className="space-y-3 border-t border-slate-100 pt-3">
      <div className={`rounded-lg px-3 py-2.5 ring-1 ${care.critical ? 'bg-rose-50 ring-rose-200' : 'ring-slate-200'}`}>
        <label className="flex items-start gap-2 text-sm font-medium text-navy-900">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-rose-600"
            checked={care.critical}
            onChange={(e) => onChange({ ...care, critical: e.target.checked })}
          />
          <span>
            <span className="inline-flex items-center gap-1.5">
              <AlertOctagon className="h-4 w-4 text-rose-600" aria-hidden />
              {t('care.approve.critical')}
            </span>
            <span className="mt-0.5 block text-xs font-normal text-slate-500">{t('care.approve.criticalHint')}</span>
          </span>
        </label>
        {care.critical ? (
          <label className="mt-2 block text-xs font-medium text-slate-600">
            {t('care.approve.criticalNote')}
            <textarea
              autoFocus
              required
              maxLength={500}
              value={care.criticalNote}
              onChange={(e) => onChange({ ...care, criticalNote: e.target.value })}
              placeholder={t('care.approve.criticalPlaceholder')}
              className={`${field} min-h-[64px]`}
            />
          </label>
        ) : null}
      </div>

      <div className="rounded-lg px-3 py-2.5 ring-1 ring-slate-200">
        <label className="block text-sm font-medium text-navy-900">
          <span className="inline-flex items-center gap-1.5">
            <CalendarClock className="h-4 w-4 text-teal-600" aria-hidden />
            {t('care.approve.followUp')}
          </span>
          <select
            value={care.followUpWeeks ?? ''}
            onChange={(e) => onChange({ ...care, followUpWeeks: e.target.value ? Number(e.target.value) : null })}
            className={field}
          >
            <option value="">{t('care.approve.followUpNone')}</option>
            {choices.map((w) => (
              <option key={w} value={w}>
                {inWeeks(w)}
              </option>
            ))}
          </select>
        </label>
        {recheck && !care.followUpWeeks ? (
          <div className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-950 ring-1 ring-amber-200">
            <p>{t('care.approve.recheckInText')}</p>
            <q className="mt-0.5 block text-amber-900/80">{recheck.sentence}</q>
            <button
              type="button"
              className="mt-1.5 rounded-full bg-white px-3 py-1 font-semibold text-teal-800 ring-1 ring-inset ring-teal-300 hover:bg-teal-50"
              onClick={() => onChange(withRecheck(care, recheck))}
            >
              {t('care.approve.recheckAdd', { when: inWeeks(recheck.weeks) })}
            </button>
          </div>
        ) : null}
        {care.followUpWeeks ? (
          <label className="mt-2 block text-xs font-medium text-slate-600">
            {t('care.approve.followUpReason')}
            <input
              maxLength={300}
              value={care.followUpReason}
              onChange={(e) => onChange({ ...care, followUpReason: e.target.value })}
              placeholder={t('care.approve.followUpPlaceholder')}
              className={field}
            />
          </label>
        ) : null}
      </div>
    </div>
  )
}
