import { useEffect, useState } from 'react'
import { AlertOctagon, CalendarClock, ChevronRight, ClipboardList, Loader2 } from 'lucide-react'
import { getCareOverview, type CareOverview } from '../../shared/api'
import { studyLabel } from '../../shared/lib/displayClean'
import { fmtDate, fmtDateTimeLocal } from '../../shared/lib/format'
import { fromBackendSpecies } from '../../shared/lib/patientLib'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { useLocale } from '../../shared/shell/LocaleContext'
import { SpeciesIcon3D } from '../../shared/ui/SpeciesIcon3D'
import { dueLabel, splitFollowUps } from './careLib'

const SHOWN = 5
const SHOWN_LATER = 3

/**
 * Dashboard "Takip listesi": urgent results nobody confirmed yet and follow-up studies that
 * are due. Hidden when there is nothing to follow up.
 */
export function CareBoard() {
  const { t, locale } = useLocale()
  const [data, setData] = useState<CareOverview | null>(null)
  const [all, setAll] = useState(false)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setStatus('loading')
    getCareOverview({ signal: controller.signal })
      .then((overview) => {
        if (controller.signal.aborted) return
        setData(overview)
        setStatus('ready')
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('error')
      })
    return () => controller.abort()
  }, [attempt])

  if (status === 'loading') return (
    <p className="flex items-center gap-2 text-sm text-slate-500" role="status">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t('care.board.title')} · {t('common.loading')}
    </p>
  )
  if (status === 'error') return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-rose-50 p-3 text-sm text-rose-800" role="alert">
      {t('care.board.loadFailed')}
      <button type="button" className="font-semibold underline" onClick={() => setAttempt((n) => n + 1)}>
        {t('common.retry')}
      </button>
    </div>
  )
  if (!data) return null
  const { due, later } = splitFollowUps(data.follow_ups)
  if (!data.critical.length && !due.length && !later.length) return null
  const count = data.critical.length + due.length

  // Nothing to follow up may be left out without saying so.
  const hidden =
    Math.max(0, data.critical.length - SHOWN) +
    Math.max(0, due.length - SHOWN) +
    Math.max(0, later.length - SHOWN_LATER)

  const row = (
    key: string,
    caseId: string,
    species: string,
    name: string,
    detail: string,
    badge: { text: string; cls: string },
  ) => (
    <li key={key}>
      <LocalizedLink
        to={`/vakalar/${caseId}`}
        aria-label={`${name} · ${t('care.board.viewCase')}`}
        className="flex items-center gap-3 px-4 py-2.5 transition hover:bg-teal-50/60 focus-visible:bg-teal-50/60 focus-visible:outline-none"
      >
        <SpeciesIcon3D species={fromBackendSpecies(species as never)} size={30} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-slate-900">{name}</span>
          <span className="block truncate text-xs text-slate-500">{detail}</span>
        </span>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${badge.cls}`}>{badge.text}</span>
        <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" aria-hidden />
      </LocalizedLink>
    </li>
  )

  return (
    <section id="care-board" aria-labelledby="care-board-title" className="vm-fade-up scroll-mt-24">
      <div className="mb-2 flex items-center gap-2 px-1">
        <h2 id="care-board-title" className="flex items-center gap-2 font-display text-base font-semibold text-navy-900">
          <ClipboardList className="h-4 w-4 text-teal-700" aria-hidden />
          {t('care.board.title')}
          {count ? (
            <span className="rounded-full bg-teal-600 px-2 py-0.5 text-xs font-semibold tabular-nums text-white">{count}</span>
          ) : null}
        </h2>
      </div>
      <div className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
        {data.critical.length ? (
          <div className="border-b border-rose-100 bg-rose-50/40">
            <p className="flex items-center gap-1.5 px-4 pt-3 text-xs font-semibold uppercase tracking-wide text-rose-700">
              <AlertOctagon className="h-3.5 w-3.5" aria-hidden /> {t('care.board.critical')}
            </p>
            <ul className="divide-y divide-rose-100/70">
              {data.critical.slice(0, all ? undefined : SHOWN).map((i) =>
                row(`c-${i.case_id}`, i.case_id, i.species, i.patient_name, i.note, {
                  text: fmtDateTimeLocal(i.flagged_at, locale),
                  cls: 'bg-rose-100 text-rose-800',
                }),
              )}
            </ul>
          </div>
        ) : null}
        {due.length ? (
          <div>
            <p className="flex items-center gap-1.5 px-4 pt-3 text-xs font-semibold uppercase tracking-wide text-amber-700">
              <CalendarClock className="h-3.5 w-3.5" aria-hidden /> {t('care.board.followUps')}
            </p>
            <ul className="divide-y divide-slate-100">
              {due.slice(0, all ? undefined : SHOWN).map((i) =>
                row(
                  `f-${i.case_id}`,
                  i.case_id,
                  i.species,
                  i.patient_name,
                  [studyLabel(t, i.modality, i.anatomical_region), i.reason].filter(Boolean).join(' · '),
                  {
                    text: dueLabel(i.days_left, t),
                    cls: i.state === 'overdue' ? 'bg-amber-100 text-amber-800' : 'bg-teal-50 text-teal-800',
                  },
                ),
              )}
            </ul>
          </div>
        ) : null}
        {later.length ? (
          <div className={due.length || data.critical.length ? 'border-t border-slate-100' : ''}>
            <p className="flex items-center gap-1.5 px-4 pt-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
              <CalendarClock className="h-3.5 w-3.5" aria-hidden /> {t('care.board.later')}
            </p>
            <ul className="divide-y divide-slate-100">
              {later.slice(0, all ? undefined : SHOWN_LATER).map((i) =>
                row(
                  `l-${i.case_id}`,
                  i.case_id,
                  i.species,
                  i.patient_name,
                  [studyLabel(t, i.modality, i.anatomical_region), i.reason].filter(Boolean).join(' · '),
                  { text: fmtDate(i.due_date, locale), cls: 'bg-slate-100 text-slate-600' },
                ),
              )}
            </ul>
          </div>
        ) : null}
        {hidden ? (
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll((v) => !v)}
            className="w-full border-t border-slate-100 px-4 py-2.5 text-sm font-semibold text-teal-700 hover:bg-teal-50/60"
          >
            {all ? t('care.board.showLess') : t('care.board.showAll', { n: hidden })}
          </button>
        ) : null}
      </div>
    </section>
  )
}
