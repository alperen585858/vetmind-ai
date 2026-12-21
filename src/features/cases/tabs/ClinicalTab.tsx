import { neuroValueText } from '../../../shared/lib/neuroValueText'
import { CaseMessages } from '../CaseMessages'
import { DocumentClassificationFields } from '../DocumentClassificationFields'
import { ageWeightLabel, sexNeuteredLabel, speciesLabel } from '../../../shared/lib/patientLabels'
import { useEffect, useState } from 'react'
import {
  Brain,
  ClipboardList,
  Image as ImageIcon,
  Stethoscope,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { useApp } from '../../../shared/shell/AppContext'
import { useAuth } from '../../../shared/auth/AuthContext'
import { ReassignReviewer, canReassign } from '../ReassignReviewer'
import { OwnerShareLinkCard } from '../OwnerShareLinkCard'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Card, CardHeader } from '../../../shared/ui/Card'
import { Button } from '../../../shared/ui/Button'
import { localize } from '../../../shared/lib/neuroLocalization'
import { toastErrorBody } from '../../../shared/lib/apiErrors'
import { OwnerNameField } from '../../../shared/ui/OwnerNameField'
import { PatientCorrectionCard } from '../PatientCorrectionCard'
import { canCorrect } from '../lib/patientCorrection'
import { cleanClinicalHistory, displayClinic, studyLabel } from '../../../shared/lib/displayClean'
import { reviewerDisplay } from '../../../shared/lib/reviewer'
import {
  revokeCaseReportViewLinks,
  correctImagingClassification,
  updateCaseOwner,
  updateDocumentClassification,
} from '../../../shared/api'
import { useLocalizedNavigate } from '../../../shared/hooks/useLocalizedNavigate'
import type { BackendModality, BackendAnatomicalRegion } from '../../../shared/types'
import { NOT_EVALUATED, cranialNervesText, isEvaluated, isNeuroExamEmpty } from '../../../shared/lib/neuroExam'
import type { VetCase } from '../../../shared/types'

function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="grid grid-cols-5 gap-3 py-2 text-sm">
      <dt className="col-span-2 text-slate-500">{k}</dt>
      <dd className="col-span-3 text-navy-900">{v}</dd>
    </div>
  )
}

/** Patient, clinical information and study. On a finished case the questions stand beside the result instead. */
export function Overview({ c, withMessages = true }: { c: VetCase; withMessages?: boolean }) {
  const { role, pushToast, hydrateBackendCase } = useApp()
  const { session } = useAuth()
  const { t, locale } = useLocale()
  const isVet = role === 'vet' || role === 'clinic_owner'
  const p = c.patient
  const n = c.neuro
  const loc = localize(n, c.clinical, locale)
  // Unrecorded exam items are shown as "not entered", never as a normal finding (#72).
  const item = (value: string) =>
    isEvaluated(value) ? value : <span className="font-medium text-amber-700">{t('cases.detail.notEntered')}</span>
  const caseKey = c.backendCaseId || c.id
  const [ownerOpen, setOwnerOpen] = useState(false)
  const savedOwnerName = c.ownerContactName || (c.patient.ownerName !== '—' ? c.patient.ownerName : '') || ''
  const [ownerDraft, setOwnerDraft] = useState(savedOwnerName)
  const [ownerBusy, setOwnerBusy] = useState(false)
  const [modalityDraft, setModalityDraft] = useState<BackendModality>((c.modality as BackendModality) || 'OTHER')
  const [regionDraft, setRegionDraft] = useState<BackendAnatomicalRegion>((c.anatomicalRegion as BackendAnatomicalRegion) || 'UNKNOWN')
  const [classificationBusy, setClassificationBusy] = useState(false)
  const [correctOpen, setCorrectOpen] = useState(false)
  const [correctReason, setCorrectReason] = useState('')
  const nav = useLocalizedNavigate()
  useEffect(() => {
    setModalityDraft((c.modality as BackendModality) || 'OTHER')
    setRegionDraft((c.anatomicalRegion as BackendAnatomicalRegion) || 'UNKNOWN')
  }, [caseKey, c.modality, c.anatomicalRegion])

  useEffect(() => {
    setOwnerDraft(savedOwnerName)
  }, [savedOwnerName])


  const filled = (v: ReactNode) => v != null && v !== '' && v !== '—' && !(typeof v === 'string' && !v.trim())
  const canEditOwner = isVet && c.fromBackend && caseKey.startsWith('case-')
  const patientRows: [string, ReactNode][] = [
    [t('cases.detail.rowSpeciesBreed'), [speciesLabel(p.species, t), p.breed].filter((x) => filled(x)).join(' · ')],
    [t('cases.detail.rowSex'), sexNeuteredLabel(p.sex, p.neutered, t)],
    [t('cases.detail.rowAgeWeight'), p.age || p.weight ? ageWeightLabel(p.age, p.weight, t) : ''],
    [t('reports.doc.owner'), savedOwnerName],
    [t('cases.detail.rowClinicVet'), [displayClinic(c.clinic), c.vetName].filter(Boolean).join(' · ')],
    [
      t('summaryTab.specialist'),
      canReassign(role, c.status, c.fromBackend && caseKey.startsWith('case-'), {
        assignedTo: c.assignedReviewerId,
        me: session?.email,
      }) ? (
        <>
          {c.assignedReviewerId ? reviewerDisplay(c, t) : t('cases.unassigned')}
          <ReassignReviewer caseId={caseKey} currentId={c.assignedReviewerId} onDone={() => void hydrateBackendCase(caseKey)} />
        </>
      ) : c.assignedReviewerId ? (
        reviewerDisplay(c, t)
      ) : (
        ''
      ),
    ],
  ]
  const clinicalRows: [string, ReactNode][] = [
    [t('cases.detail.rowComplaint'), cleanClinicalHistory(c.clinical.complaint)],
    [t('cases.detail.rowOnset'), c.clinical.onset && neuroValueText(c.clinical.onset, locale)],
    [t('cases.detail.rowCourse'), c.clinical.course && neuroValueText(c.clinical.course, locale)],
    [t('cases.detail.rowHistory'), cleanClinicalHistory(c.clinical.history)],
    [t('cases.detail.rowMedications'), c.clinical.medications],
    [t('cases.detail.rowHandoffNotes'), c.handoffNotes],
  ]
  const shownClinical = clinicalRows.filter(([, v]) => filled(v))

  return (
    <div className="space-y-5">
      <div className="grid gap-5 md:grid-cols-2">
        <Card>
          <CardHeader title={t('cases.detail.patient')} icon={<ClipboardList className="h-5 w-5" />} />
          <dl className="divide-y divide-slate-50 px-5 py-2">
            {patientRows.filter(([, v]) => filled(v)).map(([k, v]) => (
              <Row key={k} k={k} v={v} />
            ))}
            {c.vetEmailDeliveryStatus ? (
              <Row
                k={t('reports.doc.delivery')}
                v={
                  c.vetEmailDeliveryStatus === 'sent'
                    ? t('reportEmail.sent')
                    : c.vetEmailDeliveryStatus === 'failed'
                      ? t('reportEmail.failed')
                      : c.vetEmailDeliveryStatus === 'not_configured'
                        ? t('reportEmail.notConfigured')
                        : t('reportEmail.skipped')
                }
              />
            ) : null}
          </dl>
          {canEditOwner && canCorrect(c.status, Boolean(c.backendDraft?.immutable)) ? (
            <PatientCorrectionCard key={caseKey} c={c} caseKey={caseKey} />
          ) : null}
          {canEditOwner && !ownerOpen ? (
            <div className="px-5 pb-4">
              <button
                type="button"
                onClick={() => setOwnerOpen(true)}
                className="rounded-full border border-dashed border-slate-300 px-3 py-1 text-xs font-medium text-slate-600 transition hover:border-teal-400 hover:text-teal-700"
              >
                {savedOwnerName ? t('summaryTab.ownerChange') : t('summaryTab.ownerAdd')}
              </button>
            </div>
          ) : null}
          {canEditOwner && c.status === 'onaylandi' ? <OwnerShareLinkCard key={caseKey} caseKey={caseKey} ownerEmail={c.ownerContactEmail} /> : null}
            {canEditOwner && ownerOpen && (
              <div className="space-y-3 border-t border-slate-100 px-5 py-4">
                <OwnerNameField value={ownerDraft} onChange={setOwnerDraft} disabled={ownerBusy} />
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={ownerBusy || ownerDraft.trim() === savedOwnerName.trim()}
                    onClick={() => {
                      void (async () => {
                        setOwnerBusy(true)
                        try {
                          await updateCaseOwner(caseKey, { owner_name: ownerDraft.trim() || null })
                          await hydrateBackendCase(caseKey)
                          setOwnerOpen(false)
                          pushToast({ tone: 'success', title: t('ownerContact.attached') })
                        } catch (e) {
                          pushToast({
                            tone: 'error',
                            title: t('ownerContact.attachTitle'),
                            body: toastErrorBody(e, t),
                          })
                        } finally {
                          setOwnerBusy(false)
                        }
                      })()
                    }}
                  >
                    {t('ownerContact.attachSave')}
                  </Button>
                  {c.status === 'onaylandi' ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={ownerBusy}
                      onClick={() => {
                        void (async () => {
                          setOwnerBusy(true)
                          try {
                            await revokeCaseReportViewLinks(caseKey)
                            await hydrateBackendCase(caseKey)
                            pushToast({ tone: 'success', title: t('ownerContact.revoked') })
                          } catch (e) {
                            pushToast({
                              tone: 'error',
                              title: t('ownerContact.revokeLinks'),
                              body: toastErrorBody(e, t),
                            })
                          } finally {
                            setOwnerBusy(false)
                          }
                        })()
                      }}
                    >
                      {t('ownerContact.revokeLinks')}
                    </Button>
                  ) : null}
                </div>
              </div>
            )}
          </Card>

        <Card>
          <CardHeader title={t('cases.detail.clinicalInfo')} icon={<Stethoscope className="h-5 w-5" />} />
          {shownClinical.length ? (
            <dl className="divide-y divide-slate-50 px-5 py-2">
              {shownClinical.map(([k, v]) => (
                <Row key={k} k={k} v={v} />
              ))}
            </dl>
          ) : (
            <p className="px-5 py-4 text-sm text-slate-500">{t('summaryTab.noClinical')}</p>
          )}
          <div className="border-t border-slate-100">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-3">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-navy-900">
                <Brain className="h-4 w-4 text-teal-600" aria-hidden />
                {t('cases.detail.neuroExam')}
              </p>
              {loc ? (
                <span className="rounded-full bg-teal-50 px-2.5 py-0.5 text-xs font-medium text-teal-700">
                  {t('cases.detail.likelyLocalization')} {loc.region}
                </span>
              ) : null}
            </div>
            {isNeuroExamEmpty(n) ? (
              <p className="px-5 py-4 text-sm font-medium text-amber-700">{t('cases.detail.neuroNotEntered')}</p>
            ) : (
              <div className="grid gap-x-8 px-5 py-2 md:grid-cols-2">
                <dl className="divide-y divide-slate-50">
                  <Row k={t('cases.detail.rowConsciousness')} v={item(n.consciousness)} />
                  <Row k={t('cases.detail.rowGait')} v={<>{item(n.gait)}{n.limbs.length ? ` — ${n.limbs.join(', ')}` : ''}</>} />
                  <Row k={t('cases.detail.rowPostural')} v={<>{item(n.posturalThoracic)} / {item(n.posturalPelvic)}</>} />
                  <Row k={t('cases.detail.rowReflexes')} v={<>{item(n.reflexThoracic)} / {item(n.reflexPelvic)}</>} />
                </dl>
                <dl className="divide-y divide-slate-50">
                  <Row k={t('cases.detail.rowCranialNerves')} v={item(cranialNervesText(n, NOT_EVALUATED))} />
                  <Row k={t('cases.detail.rowDeepPain')} v={item(n.deepPain)} />
                  <Row k={t('cases.detail.rowHyperesthesia')} v={item(n.hyperesthesia)} />
                </dl>
              </div>
            )}
          </div>
        </Card>
      </div>

      {withMessages ? (
        // The status card's "ask the specialist" and the result's ask button scroll here.
        <div id="case-ask" className="scroll-mt-24">
          <CaseMessages c={c} />
        </div>
      ) : null}

      <Card>
        <CardHeader title={t('summaryTab.imaging')} icon={<ImageIcon className="h-5 w-5" />} />
        <p className="px-5 pb-4 text-sm text-navy-900">
          {[
            studyLabel(t, c.modality, c.anatomicalRegion),
            c.seriesCount != null || c.instanceCount != null
              ? t('cases.detail.seriesImages', { series: c.seriesCount ?? '—', images: c.instanceCount ?? '—' })
              : '',
          ]
            .filter(Boolean)
            .join(' · ') || '—'}
        </p>
          {isVet && c.fromBackend && c.documentClassificationEditable && <div className="space-y-3 px-5 py-3">
            <DocumentClassificationFields modality={modalityDraft} region={regionDraft} onModality={setModalityDraft} onRegion={setRegionDraft} disabled={classificationBusy} />
            <Button size="sm" disabled={classificationBusy || (modalityDraft === c.modality && regionDraft === c.anatomicalRegion)} onClick={() => {
              void (async () => {
                setClassificationBusy(true)
                try {
                  await updateDocumentClassification(caseKey, modalityDraft, regionDraft)
                  await hydrateBackendCase(caseKey)
                } catch (e) {
                  pushToast({ tone: 'error', title: locale === 'tr' ? 'Seçim kaydedilemedi' : 'Could not save selection', body: toastErrorBody(e, t) })
                } finally { setClassificationBusy(false) }
              })()
            }}>{locale === 'tr' ? 'Çekim bilgilerini kaydet' : 'Save imaging details'}</Button>
          </div>}
          {isVet && c.fromBackend && c.imagingClassificationCorrectable && !correctOpen && (
            <div className="px-5 pb-4">
              <Button size="sm" variant="secondary" onClick={() => setCorrectOpen(true)}>{t('cases.detail.correctImaging.open')}</Button>
            </div>
          )}
          {isVet && c.fromBackend && c.imagingClassificationCorrectable && correctOpen && (
            <div className="space-y-3 px-5 py-3">
              <p className="text-sm text-slate-600">{t('cases.detail.correctImaging.body')}</p>
              <DocumentClassificationFields modality={modalityDraft} region={regionDraft} onModality={setModalityDraft} onRegion={setRegionDraft} disabled={classificationBusy} />
              <label className="block">
                <span className="label">{t('cases.detail.correctImaging.reason')} *</span>
                <input className="input mt-1" value={correctReason} maxLength={500} disabled={classificationBusy}
                  placeholder={t('cases.detail.correctImaging.reasonPlaceholder')} onChange={(e) => setCorrectReason(e.target.value)} />
              </label>
              <div className="flex gap-2">
                <Button size="sm" disabled={classificationBusy || correctReason.trim().length < 3 || (modalityDraft === c.modality && regionDraft === c.anatomicalRegion)} onClick={() => {
                  void (async () => {
                    setClassificationBusy(true)
                    try {
                      await correctImagingClassification(caseKey, modalityDraft, regionDraft, correctReason.trim())
                      await hydrateBackendCase(caseKey)
                      pushToast({ tone: 'success', title: t('cases.detail.correctImaging.done'), body: t('cases.detail.correctImaging.doneBody') })
                      setCorrectOpen(false)
                      setCorrectReason('')
                      nav(`/vakalar/${c.id}/isleme`)
                    } catch (e) {
                      pushToast({ tone: 'error', title: t('cases.detail.correctImaging.failed'), body: toastErrorBody(e, t) })
                    } finally { setClassificationBusy(false) }
                  })()
                }}>{t('cases.detail.correctImaging.confirm')}</Button>
                <Button size="sm" variant="ghost" disabled={classificationBusy} onClick={() => { setCorrectOpen(false); setCorrectReason('') }}>{t('common.cancel')}</Button>
              </div>
            </div>
          )}

      </Card>
    </div>
  )
}
