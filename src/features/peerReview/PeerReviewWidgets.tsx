import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, ScanEye } from 'lucide-react'
import {
  getPeerReviewPolicy,
  getPeerReviewQueue,
  getPeerReviewResults,
  PEER_REVIEW_RATES,
  savePeerReviewPolicy,
  type PeerReviewQueueItem,
  type PeerReviewResult,
} from '../../shared/api'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { studyLabel } from '../../shared/lib/displayClean'
import { fmtDateTimeLocal } from '../../shared/lib/format'
import { useApp } from '../../shared/shell/AppContext'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { useLocale } from '../../shared/shell/LocaleContext'
import { SpeciesIcon3D } from '../../shared/ui/SpeciesIcon3D'
import { actorName } from '../../shared/lib/caseTimeline'
import { fromBackendSpecies } from '../../shared/lib/patientLib'

/** Radiologist dashboard: approved reports waiting for my second read. Hidden when empty. */
export function PeerReviewQueueCard() {
  const { t, locale } = useLocale()
  const [items, setItems] = useState<PeerReviewQueueItem[] | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    getPeerReviewQueue({ signal: controller.signal })
      .then(setItems)
      .catch(() => {
        if (!controller.signal.aborted) setItems(null)
      })
    return () => controller.abort()
  }, [])

  if (!items?.length) return null
  return (
    <section aria-labelledby="peer-queue-title" className="vm-fade-up">
      <div className="mb-2 flex items-center gap-2 px-1">
        <h2 id="peer-queue-title" className="flex items-center gap-2 font-display text-base font-semibold text-navy-900">
          <ScanEye className="h-4 w-4 text-indigo-600" aria-hidden />
          {t('peerReview.queueTitle')}
          <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-xs font-semibold tabular-nums text-white">{items.length}</span>
        </h2>
      </div>
      <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
        {items.slice(0, 6).map((i) => (
          <li key={i.case_id}>
            <LocalizedLink
              to={`/vakalar/${i.case_id}`}
              className="flex items-center gap-3 px-4 py-2.5 transition hover:bg-indigo-50/50 focus-visible:bg-indigo-50/50 focus-visible:outline-none"
            >
              <SpeciesIcon3D species={fromBackendSpecies(i.species)} size={30} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-slate-900">{i.patient_name}</span>
                <span className="block truncate text-xs text-slate-500">
                  {[studyLabel(t, i.modality, i.anatomical_region), t('peerReview.by', { name: actorName(i.original_reviewer_id ?? undefined, t) })].join(' · ')}
                </span>
              </span>
              <span className="shrink-0 text-xs text-slate-400">{fmtDateTimeLocal(i.assigned_at, locale)}</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" aria-hidden />
            </LocalizedLink>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Clinic manager (Ekibim): what share of approved reports gets a second read. */
export function PeerReviewPolicyCard() {
  const { t } = useLocale()
  const { pushToast } = useApp()
  const [rate, setRate] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void getPeerReviewPolicy()
      .then((p) => setRate(p.rate_percent))
      .catch(() => setRate(null))
  }, [])

  if (rate === null) return null
  const change = async (next: number) => {
    const before = rate
    setRate(next)
    setSaving(true)
    try {
      await savePeerReviewPolicy(next)
      pushToast({ tone: 'success', title: t('peerReview.policySaved') })
    } catch (err) {
      setRate(before)
      pushToast({ tone: 'error', title: t('peerReview.policyFailed'), body: toastErrorBody(err, t) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="flex flex-wrap items-center gap-3 rounded-2xl bg-white px-4 py-3 shadow-sm ring-1 ring-slate-200">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-indigo-700 ring-1 ring-indigo-100">
        <ScanEye className="h-5 w-5" aria-hidden />
      </span>
      <div className="min-w-[11rem] flex-1">
        <p className="text-sm font-semibold text-navy-900">{t('peerReview.policyTitle')}</p>
        <p className="text-xs text-slate-500">{t('peerReview.policyHint')}</p>
      </div>
      <label className="text-xs font-medium text-slate-600">
        <span className="sr-only">{t('peerReview.policyTitle')}</span>
        <select
          value={rate}
          disabled={saving}
          onChange={(e) => void change(Number(e.target.value))}
          className="rounded-lg border-0 py-1.5 pl-3 pr-8 text-sm text-slate-900 ring-1 ring-slate-200 focus:ring-2 focus:ring-teal-400"
        >
          {PEER_REVIEW_RATES.map((r) => (
            <option key={r} value={r}>
              {r === 0 ? t('peerReview.rateOff') : t('peerReview.rate', { n: r })}
            </option>
          ))}
        </select>
      </label>
    </section>
  )
}

/** Team card: open the second reads that differed from this radiologist's report. */
export function PeerDifferences({ subject, count }: { subject: string; count: number }) {
  const { t, locale } = useLocale()
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<PeerReviewResult[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!open || rows) return
    let cancelled = false
    getPeerReviewResults(subject)
      .then((r) => {
        if (!cancelled) setRows(r)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [open, rows, subject])

  return (
    <div className="mt-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:text-indigo-800"
      >
        <ChevronDown className={`h-3.5 w-3.5 transition ${open ? 'rotate-180' : ''}`} aria-hidden />
        {t('peerReview.showDifferences', { n: count })}
      </button>
      {open ? (
        failed ? (
          <p className="mt-1 text-xs text-rose-600">{t('peerReview.differencesFailed')}</p>
        ) : rows === null ? (
          <p className="mt-1 text-xs text-slate-400">{t('common.loading')}</p>
        ) : (
          <ul className="mt-1.5 space-y-1.5">
            {rows.map((r) => (
              <li key={r.case_id}>
                <LocalizedLink
                  to={`/vakalar/${r.case_id}`}
                  className="block rounded-lg bg-white px-2.5 py-1.5 ring-1 ring-slate-200 transition hover:ring-indigo-200"
                >
                  <span className="flex items-center gap-2 text-xs">
                    <span className={`font-semibold ${r.score === 'major' ? 'text-rose-700' : 'text-amber-700'}`}>
                      {t(`peerReview.score.${r.score}`)}
                    </span>
                    <span className="truncate font-medium text-slate-800">{r.patient_name}</span>
                    <span className="ml-auto shrink-0 text-slate-400">{fmtDateTimeLocal(r.completed_at, locale)}</span>
                  </span>
                  {r.comment ? <span className="mt-0.5 line-clamp-2 block text-xs text-slate-600">{r.comment}</span> : null}
                </LocalizedLink>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  )
}
