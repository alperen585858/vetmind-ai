import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, ChevronDown, FileText, History, Link2, Loader2, Unlink } from 'lucide-react'
import { Card, CardHeader } from '../../shared/ui/Card'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { useLocale } from '../../shared/shell/LocaleContext'
import { useApp } from '../../shared/shell/AppContext'
import { modalityLabel, regionLabel } from '../../shared/lib/displayClean'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { getCasePriorStudies, linkCasePatient } from '../../shared/api'
import type { BackendCasePriorStudies, BackendPatient, BackendPriorStudy } from '../../shared/types'
import { PatientPicker } from './PatientPicker'
import { PriorReport } from './PriorReport'
import { fromBackendSpecies, relativeAge, studyDate, studyDayRelation } from '../../shared/lib/patientLib'

// The comparison viewer pulls in the DICOM viewer; load it only when opened.
const ComparisonViewer = lazy(() => import('./ComparisonViewer').then((m) => ({ default: m.ComparisonViewer })))

/**
 * Issue #108: the same animal's other studies, shown on the case page and the radiologist
 * workspace. Comparable studies (same modality and region) come first.
 */
export function PriorStudiesPanel(props: PanelProps) {
  // A search, open report or comparison belongs to exactly one case.
  return <CaseHistory key={props.caseId} {...props} />
}

type PanelProps = {
  caseId: string
  canLink: boolean
  /** Called after the case was linked to (or unlinked from) a patient record. */
  onLinked?: () => void
}

function CaseHistory({ caseId, canLink, onLinked }: PanelProps) {
  const { t, locale } = useLocale()
  const { pushToast } = useApp()
  const [data, setData] = useState<BackendCasePriorStudies | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [comparing, setComparing] = useState<BackendPriorStudy | null>(null)
  const [searching, setSearching] = useState(false)
  const [reading, setReading] = useState<string | null>(null)

  const [revision, setRevision] = useState(0)
  const load = () => {
    setData(null)
    setFailed(false)
    setRevision(n => n + 1)
  }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    getCasePriorStudies(caseId, { signal })
      .then(history => {
        if (!signal.aborted) setData(history)
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true)
      })
    return () => controller.abort()
  }, [caseId, revision])

  // A second click can arrive before React commits the disabled state.
  const writing = useRef(false)
  useEffect(() => () => { writing.current = false }, [])

  const link = async (patient: BackendPatient | null) => {
    if (!canLink || writing.current) return
    writing.current = true
    setBusy(true)
    try {
      await linkCasePatient(caseId, patient?.patient_id ?? null)
      if (!writing.current) return
      setSearching(false)
      setComparing(null)
      setReading(null)
      pushToast({
        tone: 'success',
        title: patient ? t('patients.linkedToast', { name: patient.name }) : t('patients.unlinkedToast'),
      })
      load()
      onLinked?.()
    } catch (err) {
      if (!writing.current) return
      pushToast({ tone: 'error', title: t('patients.linkFailed'), body: toastErrorBody(err, t) })
    } finally {
      if (writing.current) {
        writing.current = false
        setBusy(false)
      }
    }
  }

  if (failed) {
    return (
      <Card className="p-5">
        <div role="alert" className="text-sm text-rose-700">
          {t('patients.priorLoadFailed')}
          <button type="button" className="ml-2 underline" onClick={load}>{t('common.retry')}</button>
        </div>
      </Card>
    )
  }
  if (!data) {
    return (
      <Card className="p-5">
        <p className="flex items-center gap-2 text-sm text-slate-500" aria-busy="true">
          <Loader2 className="h-4 w-4 animate-spin" /> {t('patients.loadingPrior')}
        </p>
      </Card>
    )
  }

  const caseDate = studyDate({ study_date: data.case_study_date, created_at: data.case_created_at ?? new Date().toISOString() })
  const dateFmt = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'tr-TR', { dateStyle: 'medium', timeZone: 'UTC' })

  return (
    <div className="space-y-4">
      <Card className="p-5">
        <CardHeader title={t('patients.priorTitle')} icon={<History className="h-5 w-5" />} />

        {!data.patient ? (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">{t('patients.notLinked')}</p>
            {data.suggestions.length > 0 && (
              <ul className="space-y-2">
                {data.suggestions.map((s) => (
                  <li
                    key={s.patient.patient_id}
                    className="flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-inset ring-amber-200"
                  >
                    <span className="min-w-0 flex-1">
                      {t(s.reason === 'dicom_patient_id' ? 'patients.suggestDicom' : 'patients.suggestName', {
                        name: s.patient.name,
                        species: fromBackendSpecies(s.patient.species),
                      })}
                    </span>
                    {canLink && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void link(s.patient)}
                        className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-3 py-1 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-60"
                      >
                        <Link2 className="h-3.5 w-3.5" /> {t('patients.link')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canLink && !busy &&
              (searching ? (
                <PatientPicker selected={null} onSelect={(p) => p && void link(p)} typedName="" typedSpecies="Diğer" />
              ) : (
                <button type="button" className="text-sm font-medium text-teal-700 hover:underline" onClick={() => setSearching(true)}>
                  {t('patients.searchToLink')}
                </button>
              ))}
          </div>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold text-navy-900">{data.patient.name}</span>
              <span className="text-slate-500">
                · {fromBackendSpecies(data.patient.species)}
                {data.patient.breed ? ` · ${data.patient.breed}` : ''}
                {data.patient.microchip ? ` · ${t('patients.microchip')}: ${data.patient.microchip}` : ''}
              </span>
              {canLink && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void link(null)}
                  className="ml-auto inline-flex items-center gap-1 text-xs text-slate-500 hover:text-rose-700"
                >
                  <Unlink className="h-3.5 w-3.5" /> {t('patients.unlink')}
                </button>
              )}
            </div>
            {data.studies.length === 0 ? (
              <p className="text-sm text-slate-500">{t('patients.noPrior')}</p>
            ) : (
              <ul className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200">
                {data.studies.map((s) => {
                  const when = studyDate(s)
                  const age = relativeAge(when, caseDate)
                  const relation = studyDayRelation(when, caseDate)
                  return (
                    <li key={s.case_id} className="flex flex-wrap items-start gap-3 px-3 py-3">
                      <div className="min-w-[min(16rem,100%)] flex-1">
                        <p className="text-sm font-medium text-navy-900">
                          {dateFmt.format(when)}
                          <span className="ml-2 text-xs font-normal text-slate-500">
                            {relation === 'earlier' ? t(`patients.ago.${age.unit}`, { n: age.value }) : t(relation === 'same' ? 'patients.sameDay' : 'patients.later')}
                          </span>
                          {s.comparable && (
                            <span className="ml-2 rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-800">
                              {t('patients.comparable')}
                            </span>
                          )}
                        </p>
                        <p className="text-xs text-slate-500">
                          {modalityLabel(t, s.modality)} · {regionLabel(t, s.anatomical_region)} ·{' '}
                          {s.approved_report_version ? t('patients.reportApproved') : t('patients.reportPending')}
                        </p>
                        {s.impression_excerpt && reading !== s.case_id && (
                          <p className="mt-1 line-clamp-2 text-sm text-slate-700">{s.impression_excerpt}</p>
                        )}
                      </div>
                      <div className="flex max-w-full flex-wrap gap-2">
                        {s.approved_report_version ? (
                          <button
                            type="button"
                            aria-expanded={reading === s.case_id}
                            onClick={() => setReading((now) => (now === s.case_id ? null : s.case_id))}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <ChevronDown className={`h-3.5 w-3.5 transition ${reading === s.case_id ? 'rotate-180' : ''}`} aria-hidden />
                            {t(reading === s.case_id ? 'patients.hideReport' : 'patients.readReport')}
                          </button>
                        ) : null}
                        <LocalizedLink
                          to={`/vakalar/${s.case_id}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <FileText className="h-3.5 w-3.5" /> {t('patients.openCase')}
                        </LocalizedLink>
                        {s.has_dicom && (
                          <button
                            type="button"
                            onClick={() => setComparing(s)}
                            aria-pressed={comparing?.case_id === s.case_id}
                            className="inline-flex items-center gap-1 rounded-lg bg-vet-turquoise px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90"
                          >
                            <ArrowLeftRight className="h-3.5 w-3.5" /> {t('patients.compare')}
                          </button>
                        )}
                      </div>
                      {reading === s.case_id && s.approved_report_version ? (
                        <div className="w-full">
                          <PriorReport caseId={s.case_id} version={s.approved_report_version} />
                        </div>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </Card>

      {comparing && (
        <Suspense
          fallback={
            <Card className="p-5">
              <Loader2 className="h-4 w-4 animate-spin" />
            </Card>
          }
        >
          <ComparisonViewer currentCaseId={caseId} currentDate={caseDate} prior={comparing} onClose={() => setComparing(null)} />
        </Suspense>
      )}
    </div>
  )
}
