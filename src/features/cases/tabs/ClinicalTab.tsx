import { neuroValueText } from '../../../shared/lib/neuroValueText'
import { DocumentClassificationFields } from '../DocumentClassificationFields'
import { ageWeightLabel, sexNeuteredLabel, speciesLabel } from '../../../shared/lib/patientLabels'
import { useEffect, useState } from 'react'
import {
  Brain,
  ClipboardList,
  Image as ImageIcon,
  MessageCircle,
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
import { fmtDateTimeLocal } from '../../../shared/lib/format'
import { USERS } from '../../../shared/demo/users'
import { cleanClinicalHistory, displayClinic, studyLabel } from '../../../shared/lib/displayClean'
import { reviewerDisplay } from '../../../shared/lib/reviewer'
import {
  appendCaseClinicalNote,
  closeCaseInfoRequest,
  createCaseInfoRequest,
  getBackendCase,
  replyCaseInfoRequest,
  revokeCaseReportViewLinks,
  updateCaseOwner,
  updateDocumentClassification,
} from '../../../shared/api'
import type { BackendCaseRecord, BackendModality, BackendAnatomicalRegion } from '../../../shared/types'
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

export function Overview({ c }: { c: VetCase }) {
  const { role, pushToast, hydrateBackendCase } = useApp()
  const { session } = useAuth()
  const { t, locale } = useLocale()
  const isVet = role === 'vet' || role === 'clinic_owner'
  const isExpert = role === 'expert'
  const p = c.patient
  const n = c.neuro
  const loc = localize(n, c.clinical, locale)
  // Unrecorded exam items are shown as "not entered", never as a normal finding (#72).
  const item = (value: string) =>
    isEvaluated(value) ? value : <span className="font-medium text-amber-700">{t('cases.detail.notEntered')}</span>
  const caseKey = c.backendCaseId || c.id
  const [msg, setMsg] = useState('')
  const [ownerOpen, setOwnerOpen] = useState(false)
  const [replyDraft, setReplyDraft] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [backendExtras, setBackendExtras] = useState<Pick<
    BackendCaseRecord,
    'info_requests' | 'clinical_notes_log'
  > | null>(null)
  const [extrasTick, setExtrasTick] = useState(0)
  const savedOwnerName = c.ownerContactName || (c.patient.ownerName !== '—' ? c.patient.ownerName : '') || ''
  const [ownerDraft, setOwnerDraft] = useState(savedOwnerName)
  const [ownerBusy, setOwnerBusy] = useState(false)
  const [modalityDraft, setModalityDraft] = useState<BackendModality>((c.modality as BackendModality) || 'OTHER')
  const [regionDraft, setRegionDraft] = useState<BackendAnatomicalRegion>((c.anatomicalRegion as BackendAnatomicalRegion) || 'UNKNOWN')
  const [classificationBusy, setClassificationBusy] = useState(false)
  useEffect(() => {
    setModalityDraft((c.modality as BackendModality) || 'OTHER')
    setRegionDraft((c.anatomicalRegion as BackendAnatomicalRegion) || 'UNKNOWN')
  }, [caseKey, c.modality, c.anatomicalRegion])

  useEffect(() => {
    setOwnerDraft(savedOwnerName)
  }, [savedOwnerName])

  useEffect(() => {
    if (!c.fromBackend || !caseKey.startsWith('case-')) {
      setBackendExtras(null)
      return
    }
    let cancelled = false
    void getBackendCase(caseKey)
      .then((rec) => {
        if (cancelled) return
        setBackendExtras({
          info_requests: rec.info_requests,
          clinical_notes_log: rec.clinical_notes_log,
        })
      })
      .catch(() => {
        if (!cancelled) setBackendExtras(null)
      })
    return () => {
      cancelled = true
    }
  }, [caseKey, c.fromBackend, extrasTick])

  const refresh = async () => {
    if (caseKey.startsWith('case-')) await hydrateBackendCase(caseKey)
    setExtrasTick((t) => t + 1)
  }

  const addNote = async () => {
    if (!msg.trim() || !caseKey.startsWith('case-')) return
    setBusy(true)
    try {
      await appendCaseClinicalNote(caseKey, msg.trim())
      setMsg('')
      pushToast({ tone: 'success', title: t('cases.detail.toastNoteAdded') })
      await refresh()
    } catch (e) {
      pushToast({ tone: 'error', title: t('cases.detail.toastNoteFailed'), body: toastErrorBody(e, t) })
    } finally {
      setBusy(false)
    }
  }

  const roleLabel = (role: string) => {
    if (role === 'expert') return t('cases.detail.roleExpert')
    if (role === 'vet' || role === 'clinic_owner') return t('cases.detail.roleVet')
    return role
  }
  // Who wrote a note (#68): stored name, else the demo persona for demo accounts, else the
  // e-mail's local part. Never "anonymous" or a raw e-mail address.
  const noteAuthor = (n: { author_name?: string | null; author_subject: string; author_role: string }) => {
    if (n.author_name?.trim()) return n.author_name.trim()
    const persona = USERS[n.author_role as keyof typeof USERS]
    if (persona && (n.author_subject.endsWith('@demo.local') || n.author_subject === 'anonymous')) return persona.name
    return n.author_subject.split('@')[0]
  }

  const statusLabel = (status: string) => {
    if (status === 'OPEN') return t('cases.detail.statusOpen')
    if (status === 'ANSWERED') return t('cases.detail.statusAnswered')
    if (status === 'CLOSED') return t('cases.detail.statusClosed')
    return status
  }

  // The vet <-> radiologist channel (#70): a vet always asks the radiologist, a radiologist the vet.
  const askInfo = async () => {
    if (!msg.trim() || !caseKey.startsWith('case-')) return
    const target = isExpert ? 'vet' : 'expert'
    setBusy(true)
    try {
      await createCaseInfoRequest(caseKey, {
        body: msg.trim(),
        to_role: target,
      })
      setMsg('')
      pushToast({
        tone: 'info',
        title:
          target === 'expert'
            ? t('cases.detail.toastExpertQuestionSent')
            : t('cases.detail.toastInfoRequestOpened'),
      })
      await refresh()
    } catch (e) {
      pushToast({ tone: 'error', title: t('cases.detail.toastRequestFailed'), body: toastErrorBody(e, t) })
    } finally {
      setBusy(false)
    }
  }


  const filled = (v: ReactNode) => v != null && v !== '' && v !== '—' && !(typeof v === 'string' && !v.trim())
  const canEditOwner = isVet && c.fromBackend && caseKey.startsWith('case-')
  const canMessage = (isVet || isExpert) && c.fromBackend && caseKey.startsWith('case-')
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
  const notesLog = backendExtras?.clinical_notes_log || []
  const requests = backendExtras?.info_requests || []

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
          {canEditOwner && c.status === 'onaylandi' ? <OwnerShareLinkCard key={caseKey} caseKey={caseKey} /> : null}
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
                          setExtrasTick((n) => n + 1)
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

      {canMessage && (
        <Card>
          <CardHeader
            title={isExpert ? t('summaryTab.msgTitleExpert') : t('summaryTab.msgTitleVet')}
            subtitle={isExpert ? t('summaryTab.msgHintExpert') : t('summaryTab.msgHintVet')}
            icon={<MessageCircle className="h-5 w-5" />}
          />
          <div className="space-y-4 px-5 pb-5" data-testid="clinical-notes">
            <textarea
              className="input min-h-[72px] text-sm"
              data-testid="case-message-input"
              value={msg}
              onChange={(e) => setMsg(e.target.value)}
              placeholder={isExpert ? t('summaryTab.msgPlaceholderExpert') : t('summaryTab.msgPlaceholderVet')}
            />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" data-testid="info-request-send" disabled={busy || !msg.trim()} onClick={() => void askInfo()}>
                {t('summaryTab.ask')}
              </Button>
              <Button size="sm" variant="secondary" data-testid="clinical-note-save" disabled={busy || !msg.trim()} onClick={() => void addNote()}>
                {t('summaryTab.addInfo')}
              </Button>
            </div>

            {requests.length > 0 && (
              <div>
                <p className="mb-2 text-xs font-semibold text-slate-500">{t('summaryTab.questions')}</p>
                <ul className="space-y-2 text-xs">
                  {(backendExtras?.info_requests || []).map((r) => (
                    <li key={r.request_id} className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                      <p className="font-medium text-navy-900">
                        {t('cases.detail.requestMeta', {
                          status: statusLabel(r.status),
                          role: roleLabel(r.to_role),
                        })}
                      </p>
                      <p className="mt-0.5 text-navy-900">{r.body}</p>
                      {r.reply ? <p className="text-teal-800">{t('cases.detail.replyLabel')} {r.reply}</p> : null}
                      {r.status === 'OPEN' && (
                        <div className="mt-2 flex flex-wrap items-end gap-2">
                          <input
                            className="input flex-1 text-sm"
                            placeholder={t('cases.detail.replyPlaceholder')}
                            value={replyDraft[r.request_id] || ''}
                            onChange={(e) => setReplyDraft((prev) => ({ ...prev, [r.request_id]: e.target.value }))}
                          />
                          <Button
                            size="sm"
                            disabled={busy || !(replyDraft[r.request_id] || '').trim()}
                            onClick={() =>
                              void replyCaseInfoRequest(caseKey, r.request_id, replyDraft[r.request_id].trim())
                                .then(() => refresh())
                                .then(() => pushToast({ tone: 'success', title: t('cases.detail.toastReplySaved') }))
                                .catch((e) =>
                                  pushToast({
                                    tone: 'error',
                                    title: t('cases.detail.toastReplyFailed'),
                                    body: toastErrorBody(e, t),
                                  }),
                                )
                            }
                          >
                            {t('cases.detail.reply')}
                          </Button>
                        </div>
                      )}
                      {(r.status === 'ANSWERED' || r.status === 'OPEN') && (
                        <button
                          type="button"
                          className="mt-1 text-teal-700 hover:underline"
                          onClick={() =>
                            void closeCaseInfoRequest(caseKey, r.request_id)
                              .then(() => refresh())
                              .then(() => pushToast({ tone: 'info', title: t('cases.detail.toastRequestClosed') }))
                          }
                        >
                          {t('cases.detail.closeRequest')}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {notesLog.length > 0 && (
              <div>
                <p className="mb-2 text-xs font-semibold text-slate-500">{t('summaryTab.addedInfo')}</p>
                <ul className="max-h-48 space-y-2 overflow-y-auto">
                  {notesLog.map((n) => (
                    <li key={n.note_id} className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2" data-testid="clinical-note">
                      <p className="whitespace-pre-wrap text-sm text-navy-900">{n.body}</p>
                      <p className="mt-1 text-[11px] text-slate-500">
                        {noteAuthor(n)} · {roleLabel(n.author_role)} · {fmtDateTimeLocal(n.created_at, locale)}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Card>
      )}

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
                  await refresh()
                } catch (e) {
                  pushToast({ tone: 'error', title: locale === 'tr' ? 'Seçim kaydedilemedi' : 'Could not save selection', body: toastErrorBody(e, t) })
                } finally { setClassificationBusy(false) }
              })()
            }}>{locale === 'tr' ? 'Çekim bilgilerini kaydet' : 'Save imaging details'}</Button>
          </div>}

      </Card>
    </div>
  )
}
