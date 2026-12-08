import { useEffect, useState } from 'react'
import { ChevronRight, ScanEye } from 'lucide-react'
import {
  getPeerReviewPolicy,
  getPeerReviewQueue,
  PEER_REVIEW_RATES,
  savePeerReviewPolicy,
  type PeerReviewQueueItem,
} from '../../shared/api'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { studyLabel } from '../../shared/lib/displayClean'
import { fmtDateTimeLocal } from '../../shared/lib/format'
import { useApp } from '../../shared/shell/AppContext'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { useLocale } from '../../shared/shell/LocaleContext'
import { SpeciesIcon3D } from '../../shared/ui/SpeciesIcon3D'
import { actorName } from '../cases/lib/caseTimeline'
import { fromBackendSpecies } from '../patients/patientLib'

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
      <div className="min-w-0 flex-1">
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
