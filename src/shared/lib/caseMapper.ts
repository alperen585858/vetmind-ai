import type {
  BackendAnatomicalRegion,
  BackendCaseRecord,
  BackendCaseSummary,
  BackendDraftReport,
  BackendFindings,
  BackendModality,
  AttachedDocType,
  DocType,
  CaseDocument,
  CaseStatus,
  ClinicalInfo,
  NeuroExam,
  Patient,
  Species,
  VetCase,
} from '../types'
import { DOC_TYPE_CODE } from '../types'
import type { TranslateFn } from '../../i18n'
import { translate } from '../../i18n'
import { aiOriginalSections, draftToSections, pipelineToAssessment } from '../api'
import { USERS } from '../demo/users'
import { demoAccountName } from '../auth/session'
import { UNEVALUATED_NEURO } from './neuroExam'
import { cleanClinicalHistory, displayClinic } from './displayClean'

const defaultT: TranslateFn = (key) => translate('tr', key)

/** No exam on file: every item is "not evaluated" — never shown as a normal exam (#72). */
const UNKNOWN_NEURO: NeuroExam = UNEVALUATED_NEURO

function neuroFromStructured(
  raw: Record<string, string | string[] | boolean | number | null> | null | undefined,
): NeuroExam {
  if (!raw || typeof raw !== 'object') return { ...UNKNOWN_NEURO }
  const str = (k: string, fallback: string) => {
    const v = raw[k]
    return typeof v === 'string' && v.trim() ? v : fallback
  }
  const list = (k: string): string[] => {
    const v = raw[k]
    if (Array.isArray(v)) return v.map(String)
    if (typeof v === 'string' && v.trim()) return v.split(',').map((s) => s.trim()).filter(Boolean)
    return []
  }
  return {
    consciousness: str('consciousness', UNKNOWN_NEURO.consciousness) as NeuroExam['consciousness'],
    gait: str('gait', UNKNOWN_NEURO.gait) as NeuroExam['gait'],
    limbs: list('limbs'),
    posturalThoracic: str('posturalThoracic', UNKNOWN_NEURO.posturalThoracic) as NeuroExam['posturalThoracic'],
    posturalPelvic: str('posturalPelvic', UNKNOWN_NEURO.posturalPelvic) as NeuroExam['posturalPelvic'],
    reflexThoracic: str('reflexThoracic', UNKNOWN_NEURO.reflexThoracic) as NeuroExam['reflexThoracic'],
    reflexPelvic: str('reflexPelvic', UNKNOWN_NEURO.reflexPelvic) as NeuroExam['reflexPelvic'],
    // Exams stored before #72 have no status: keep their recorded meaning (empty list = normal).
    cranialNervesStatus: str(
      'cranialNervesStatus',
      list('cranialNerves').length ? 'Bulgu var' : 'Normal',
    ) as NeuroExam['cranialNervesStatus'],
    cranialNerves: list('cranialNerves'),
    deepPain: str('deepPain', UNKNOWN_NEURO.deepPain) as NeuroExam['deepPain'],
    hyperesthesia: str('hyperesthesia', UNKNOWN_NEURO.hyperesthesia) as NeuroExam['hyperesthesia'],
  }
}

const ATTACHED_DOC_KIND: Record<string, AttachedDocType> = { pdf: 'PDF', jpeg: 'Görsel', png: 'Görsel', text: 'Metin' }

/** The vet's document label back from its backend code (#288). */
function docTypeLabel(code: string | null | undefined): DocType | undefined {
  return (Object.keys(DOC_TYPE_CODE) as DocType[]).find((label) => DOC_TYPE_CODE[label] === code)
}

export function speciesFromBackend(species: string): Species {
  if (species === 'feline') return 'Kedi'
  if (species === 'other') return 'Diğer'
  return 'Köpek'
}

/** Map backend CaseLifecycleStatus → frontend CaseStatus. */
export function caseStatusFromLifecycle(status: string): CaseStatus {
  switch (status) {
    case 'analyzing':
      return 'ai_analizi'
    case 'awaiting_review':
      return 'uzman_incelemesinde'
    case 'manual_review':
      return 'manuel_inceleme'
    case 'approved':
      return 'onaylandi'
    case 'rejected':
      return 'reddedildi'
    case 'revision_requested':
      return 'revizyon'
    case 'failed':
      return 'analiz_basarisiz'
    case 'cancelled':
      return 'iptal'
    case 'awaiting_classification_confirmation':
    case 'created':
    default:
      return 'taslak'
  }
}

/** Stable anatomy codes for UI i18n (`anatomy.region.*`); no locale-locked Turkish. */
function regionLabel(region: BackendAnatomicalRegion | string | undefined): string {
  const r = String(region || '').toUpperCase()
  if (
    r === 'CERVICAL' ||
    r === 'BRAIN' ||
    r === 'THORAX' ||
    r === 'THORACOLUMBAR' ||
    r === 'OTHER' ||
    r === 'UNKNOWN'
  ) {
    return r
  }
  return region || '—'
}

/** Clinical product module label from imaging context (not a hardcoded specialty). */
export function clinicalModuleFromStudy(
  region?: BackendAnatomicalRegion | string | null,
  modality?: BackendModality | string | null,
): string {
  const r = String(region || '').toUpperCase()
  const m = String(modality || '').toUpperCase()
  // Spine first: a thoracolumbar radiograph is a spinal (neurology) study, not a chest one.
  if (r === 'THORACOLUMBAR') return 'Nöroloji'
  if (r === 'THORAX' || m === 'XR') return 'Toraks'
  if (r === 'BRAIN' || r === 'CERVICAL') return 'Nöroloji'
  if (r === 'OTHER' || r === 'UNKNOWN') return 'Genel'
  return 'Nöroloji'
}

function modalityNote(modality: BackendModality | string | undefined, region: string): string {
  return `${modality ?? 'MR'} · ${regionLabel(region as BackendAnatomicalRegion)}`
}

function emptyClinical(history?: string | null): ClinicalInfo {
  const cleaned = cleanClinicalHistory(history)
  return {
    complaint: cleaned.split('\n')[0] || '',
    onset: '',
    course: '',
    history: cleaned,
    medications: '',
  }
}

function basePatient(
  name: string,
  species: Species,
  breed?: string | null,
  ownerLabel?: string | null,
): Patient {
  return {
    name,
    species,
    breed: breed || '—',
    // Unknown until structured history provides demographics — do not invent.
    sex: '',
    neutered: null,
    age: 0,
    weight: 0,
    ownerName: ownerLabel?.trim() || '—',
    ownerPhone: '',
  }
}

function applyPatientDemographics(
  patient: Patient,
  structured?: {
    sex?: string | null
    weight_kg?: number | null
    neutered?: boolean | null
  } | null,
): Patient {
  if (!structured) return patient
  if (structured.sex === 'Erkek' || structured.sex === 'Dişi') patient.sex = structured.sex
  if (typeof structured.weight_kg === 'number' && structured.weight_kg > 0) {
    patient.weight = structured.weight_kg
  }
  if (typeof structured.neutered === 'boolean') patient.neutered = structured.neutered
  return patient
}

function ownerLabelFromBackend(
  ownerSubject?: string | null,
  petOwnerSubject?: string | null,
  ownerContactName?: string | null,
): string {
  return (ownerContactName || petOwnerSubject || ownerSubject || '').trim()
}

/**
 * Whether a case belongs to the logged-in pet owner.
 * Prefer pet_owner_subject (email); fall back to patient.ownerName for local/legacy rows.
 * Orphan approved cases (null ownership) must NOT match every owner.
 */
export function caseBelongsToOwner(
  c: Pick<VetCase, 'petOwnerSubject' | 'patient'>,
  opts: { email?: string | null; name?: string | null },
): boolean {
  const email = (opts.email || '').trim().toLowerCase()
  const name = (opts.name || '').trim()
  const subject = (c.petOwnerSubject || '').trim().toLowerCase()
  if (subject) return Boolean(email) && subject === email
  const label = (c.patient.ownerName || '').trim()
  if (!label) return false
  if (email && label.toLowerCase() === email) return true
  if (name && label === name) return true
  return false
}

/** Lightweight row for list views (from CaseSummary). */
function priorityFromBackend(p?: string | null): VetCase['priority'] {
  if (p === 'stat') return 'STAT'
  if (p === 'urgent') return 'Acil'
  if (p === 'high') return 'Yüksek'
  return 'Normal'
}

export function summaryToVetCase(s: BackendCaseSummary): VetCase {
  const species = speciesFromBackend(s.species)
  const status = caseStatusFromLifecycle(s.status)
  const created = s.created_at.slice(0, 10)
  const owner = ownerLabelFromBackend(s.owner_subject, s.pet_owner_subject, s.owner_contact_name)
  const patient = basePatient(s.patient_name, species, s.breed, owner)
  if (s.patient_age_years != null) patient.age = s.patient_age_years
  return {
    id: s.case_id,
    no: s.case_id.replace(/^case-/, 'VM-').toUpperCase(),
    patient,
    clinical: { ...emptyClinical(), complaint: s.complaint?.trim() || '' },
    neuro: { ...UNKNOWN_NEURO },
    documents: [],
    status,
    module: clinicalModuleFromStudy(s.anatomical_region, s.modality),
    priority: priorityFromBackend(s.priority),
    createdAt: created,
    createdAtIso: s.created_at,
    patientId: s.patient_id || undefined,
    criticalFinding: s.critical_finding ?? undefined,
    followUp: s.follow_up ?? undefined,
    clinic: displayClinic(s.referring_clinic) || displayClinic(s.clinic_id) || '',
    vetName: s.submitted_by_name?.trim() || (s.owner_subject ? demoAccountName(s.owner_subject) : undefined) || '',
    corrections: [],
    timeline: [{ date: s.created_at, label: 'caseLog.created', by: 'Sistem' }],
    backendCaseId: s.case_id,
    backendJobId: s.latest_job_id ?? undefined,
    fromBackend: true,
    modality: s.modality,
    anatomicalRegion: s.anatomical_region,
    // Omit → false so list rows do not hide "confirm classification" when API leaves the field unset.
    classificationConfirmed: s.classification_confirmed ?? false,
    studyInstanceUid: s.study_instance_uid ?? undefined,
    seriesCount: s.series_count ?? undefined,
    instanceCount: s.instance_count ?? undefined,
    assignedReviewerId: s.assigned_reviewer_id ?? undefined,
    assignedReviewerName: s.assigned_reviewer_name ?? undefined,
    submittedBy: s.owner_subject ?? undefined,
    awaitingReviewSince: s.awaiting_review_since ?? undefined,
    reviewDueAt: s.review_due_at ?? undefined,
    unreadMessages: s.unread_messages ?? 0,
    modelConflicts: s.model_conflicts ?? undefined,
    reportAvailableAt: s.report_available_at ?? undefined,
    reportDeliveredAt: s.report_delivered_at ?? undefined,
    reportViewedAt: s.report_viewed_at ?? undefined,
    petOwnerSubject: s.pet_owner_subject ?? undefined,
    petId: s.pet_id ?? undefined,
    submissionId: s.submission_id ?? undefined,
    ownerContactName: s.owner_contact_name ?? undefined,
    ownerContactEmail: s.owner_contact_email ?? undefined,
    ownerEmailConsent: s.owner_email_consent ?? undefined,
    ownerEmailDeliveryStatus: s.owner_email_delivery_status ?? undefined,
    currentReportVersion: s.current_report_version ?? undefined,
    reportVersionCount: s.report_version_count ?? undefined,
  }
}

/** Full hydrate from CaseRecord (findings + draft when present). */
export function recordToVetCase(r: BackendCaseRecord): VetCase {
  const species = speciesFromBackend(r.species)
  const status = caseStatusFromLifecycle(r.status)
  const structured = r.clinical_history_structured
  const clinical = emptyClinical(r.clinical_history)
  if (structured) {
    clinical.complaint = structured.complaint || clinical.complaint
    if (structured.onset === 'Akut' || structured.onset === 'Kronik') {
      clinical.onset = structured.onset
    }
    if (
      structured.course === 'Progresif' ||
      structured.course === 'Stabil' ||
      structured.course === 'İyileşen'
    ) {
      clinical.course = structured.course
    }
    clinical.medications = structured.medications || clinical.medications
    clinical.history = structured.relevant_history || clinical.history
  }
  const owner = ownerLabelFromBackend(r.owner_subject, r.pet_owner_subject, r.owner_contact_name)
  const patient = applyPatientDemographics(
    basePatient(r.patient_name, species, r.breed, owner),
    structured,
  )
  if (r.patient_age_years != null) patient.age = r.patient_age_years
  const created = r.created_at.slice(0, 10)
  const neuro = neuroFromStructured(structured?.neuro_exam ?? undefined)

  let ai = undefined
  let aiDraft = undefined
  let report = undefined
  let backendOutcome: VetCase['backendOutcome']
  let backendFindings: BackendFindings | undefined
  let backendDraft: BackendDraftReport | undefined

  if (r.structured_findings && r.draft_report) {
    backendFindings = r.structured_findings
    backendDraft = r.draft_report
    ai = pipelineToAssessment(backendFindings, backendDraft)
    report = draftToSections(backendDraft)
    // The model's frozen text, so "back to AI draft" still works after the specialist saved edits.
    aiDraft = aiOriginalSections(backendDraft) ?? { ...report }
    backendOutcome = status === 'analiz_basarisiz' ? 'failed' : status === 'manuel_inceleme' ? 'unsupported' : 'success'
  } else if (r.structured_findings && !r.draft_report) {
    backendFindings = r.structured_findings
    backendOutcome = status === 'analiz_basarisiz' ? 'failed' : 'unsupported'
  } else if (r.draft_report) {
    backendDraft = r.draft_report
    report = draftToSections(backendDraft)
    aiDraft = aiOriginalSections(backendDraft) ?? { ...report }
  }

  const approveEntry = [...(r.review_history ?? [])].reverse().find((h) => h.action === 'approve')
  const approvedBy = approveEntry?.reviewer_id
  // Backend ReviewFeedback has no timestamp; case.updated_at is the best persisted signal after approve.
  const approvedAt = status === 'onaylandi' ? r.updated_at : undefined
  const reportNo = status === 'onaylandi' ? r.case_id.replace(/^case-/, 'VMR-').toUpperCase() : undefined

  const reviewLabels: Record<string, string> = {
    approve: 'caseLog.approved',
    reject: 'caseLog.rejected',
    request_revision: 'caseLog.revisionRequested',
  }
  const reviewEvents = (r.review_history ?? []).map((h) => ({
    date: r.updated_at,
    label: reviewLabels[h.action] ?? h.action,
    detail: h.comment || undefined,
    by: ['expert@demo.local', 'expert-demo'].includes(h.reviewer_id) ? USERS.expert.name : h.reviewer_id,
  }))

  const docs: CaseDocument[] =
    r.study?.dicom_available || r.dicom_study
      ? [
          {
            id: `${r.case_id}-dicom`,
            name: `DICOM ${r.study?.study_instance_uid ?? r.dicom_study?.study_instance_uid ?? 'study'}`,
            type: 'MR Raporu' as const,
            size: r.study?.instance_count ? `${r.study.instance_count} instance` : 'metadata',
            pages: 1,
            rawText: '',
            extracted: [
              {
                field: 'Modalite / Bölge',
                value: modalityNote(r.modality, r.anatomical_region),
                source: 'case',
              },
            ],
          },
        ]
      : []
  // Attached documents (Belgeler tab, #70): the extracted text is shown as the document text.
  for (const [i, d] of (r.document_context?.documents ?? []).entries()) {
    docs.push({
      id: `${r.case_id}-doc-${i}`,
      name: d.filename,
      type: docTypeLabel(d.document_type) ?? ATTACHED_DOC_KIND[d.content_kind] ?? 'Belge',
      size: d.char_count ? `${d.char_count.toLocaleString('tr-TR')} karakter` : '—',
      pages: 1,
      rawText: (d.extracted_text ?? '') + (d.text_truncated ? ' …' : ''),
      extracted: [],
    })
  }

  return {
    id: r.case_id,
    no: r.case_id.replace(/^case-/, 'VM-').toUpperCase(),
    patient,
    clinical,
    neuro,
    documents: docs,
    status,
    module: clinicalModuleFromStudy(r.anatomical_region, r.modality),
    priority: priorityFromBackend(r.priority),
    createdAt: created,
    createdAtIso: r.created_at,
    patientId: r.patient_id || undefined,
    criticalFinding: r.critical_finding ?? undefined,
    followUp: r.follow_up ?? undefined,
    outcome: r.outcome ?? undefined,
    peerReview: r.peer_review ?? undefined,
    clinic: displayClinic(r.referring_clinic) || '',
    vetName: (r.owner_subject ? demoAccountName(r.owner_subject) : undefined) || '',
    ai,
    aiDraft,
    report,
    assignedReviewerId: r.assigned_reviewer_id ?? undefined,
    submittedBy: r.owner_subject ?? undefined,
    awaitingReviewSince: r.awaiting_review_since ?? undefined,
    reviewDueAt: r.review_due_at ?? undefined,
    handoffNotes: structured?.handoff_notes ?? undefined,
    radiologistQuestions: structured?.radiologist_questions ?? undefined,
    reportAvailableAt: r.report_available_at ?? undefined,
    reportDeliveredAt: r.report_delivered_at ?? undefined,
    trainingOptIn: Boolean(r.training_opt_in),
    reportViewedAt: r.report_viewed_at ?? undefined,
    corrections: [],
    timeline: [
      { date: r.created_at, label: 'caseLog.created', by: 'Sistem' },
      ...(r.latest_job_id ? [{ date: r.updated_at, label: 'caseLog.aiReady', by: 'Sistem' }] : []),
      ...reviewEvents,
      ...(r.report_available_at
        ? [{ date: r.report_available_at, label: 'caseLog.reportReady', by: 'Sistem' }]
        : []),
      ...(r.report_delivered_at
        ? [{ date: r.report_delivered_at, label: 'caseLog.reportDelivered', by: 'Sistem' }]
        : []),
    ],
    backendCaseId: r.case_id,
    backendJobId: r.latest_job_id ?? undefined,
    backendOutcome,
    backendFindings,
    backendDraft,
    reportVersions: (r.report_versions || []).map((v) => ({
      version: v.version,
      report_id: v.report_id,
      case_id: v.case_id,
      created_at: v.created_at,
      updated_at: v.updated_at,
      author_or_source: v.author_or_source,
      status: v.status,
      expert_review_status: v.expert_review_status,
      immutable: Boolean(v.immutable),
      revision_notes: v.revision_notes,
      reviewed_by: v.reviewed_by,
      source_kind: v.source_kind,
      model_id: v.model_id,
      model_version: v.model_version,
      synthetic: Boolean(v.synthetic),
      is_current: Boolean(v.is_current) || v.version === r.current_report_version,
    })),
    currentReportVersion: r.current_report_version ?? r.draft_report?.version ?? undefined,
    fromBackend: true,
    detailLoadedStatus: status,
    approvedBy: approvedBy ?? r.draft_report?.reviewed_by ?? undefined,
    approvedAt,
    reportNo,
    // Only a real note from the radiologist: the banners show it as the rejection /
    // revision reason, so a modality label ("MR · BRAIN") must never stand in for it.
    statusNote: r.draft_report?.reviewer_comment?.trim() || undefined,
    modality: r.modality,
    anatomicalRegion: r.anatomical_region,
    classificationConfirmed: r.classification_confirmed,
    classificationSource: r.classification_source ?? (r.dicom_ingest_id ? 'dicom' : null),
    documentClassificationEditable: Boolean(r.document_context && !r.dicom_ingest_id && !r.dicom_study && !r.study.dicom_available &&
      !r.attachment_refs?.some(a => a.kind === 'dicom') && r.status === 'created' && !r.latest_job_id &&
      !r.structured_findings && !r.draft_report && !r.report_versions?.length),
    studyInstanceUid: r.study?.study_instance_uid ?? r.dicom_study?.study_instance_uid ?? undefined,
    dicomStudy: r.dicom_study ?? undefined,
    seriesCount: r.study?.series_count ?? r.dicom_study?.series?.length ?? undefined,
    instanceCount:
      r.study?.instance_count ??
      r.dicom_study?.series?.reduce((n, s) => n + s.instances.length, 0) ??
      undefined,
    petOwnerSubject: r.pet_owner_subject ?? undefined,
    petId: r.pet_id ?? undefined,
    submissionId: r.submission_id ?? undefined,
    ownerContactName: r.owner_contact_name ?? undefined,
    ownerContactEmail: r.owner_contact_email ?? undefined,
    ownerEmailConsent: Boolean(r.owner_email_consent),
    ownerEmailDeliveryStatus: r.owner_email_delivery_status ?? undefined,
    ownerEmailDeliveryDetail: r.owner_email_delivery_detail ?? undefined,
    vetEmailDeliveryStatus: r.vet_email_delivery_status ?? undefined,
    cancelReason: r.cancel_reason ?? undefined,
    cancelledBy: r.cancelled_by ?? undefined,
    cancelledAt: r.cancelled_at ?? undefined,
  }
}

/** Expert-review facing label derived from case status (no invented review records). */
export function expertReviewLabel(status: CaseStatus, t: TranslateFn = defaultT): string {
  switch (status) {
    case 'uzman_incelemesinde':
      return t('analysis.pending')
    case 'onaylandi':
      return t('review.approved')
    case 'reddedildi':
      return t('review.rejected')
    case 'revizyon':
      return t('status.revizyon')
    case 'manuel_inceleme':
      return t('analysis.manual')
    case 'analiz_basarisiz':
      return t('analysis.noAnalysis')
    case 'ai_analizi':
    case 'isleniyor':
      return t('analysis.running')
    default:
      return t('common.dash')
  }
}

export function analysisStatusLabel(status: CaseStatus, t: TranslateFn = defaultT): string {
  switch (status) {
    case 'taslak':
      return t('analysis.pending')
    case 'isleniyor':
    case 'ai_analizi':
      return t('analysis.analyzing')
    case 'uzman_incelemesinde':
    case 'onaylandi':
    case 'reddedildi':
    case 'revizyon':
      return t('analysis.done')
    case 'analiz_basarisiz':
      return t('analysis.failed')
    case 'manuel_inceleme':
      return t('analysis.manual')
    default:
      return status
  }
}

/**
 * Merge list sync with in-memory cases.
 * Preserves hydrated report/findings when list API returns summary-only rows
 * (critical for print-PDF after a list refresh).
 */
export function mergeBackendCases(local: VetCase[], backend: VetCase[]): VetCase[] {
  const hydrated = new Map(
    local
      // A loaded detail record also survives a list refresh (#116: drafts kept their history).
      .filter((c) => c.fromBackend && (c.backendDraft || c.backendFindings || c.report || c.detailLoadedStatus))
      .map((c) => [c.id, c]),
  )
  const mergedBackend = backend.map((row) => {
    const prev = hydrated.get(row.id)
    if (!prev) return row
    // Crossing into approved: keep AI/findings but drop draft/report so print/detail re-hydrate
    // instead of showing "approved" with a stale draft body.
    if (row.status === 'onaylandi' && prev.status !== 'onaylandi') {
      return {
        ...row,
        ai: prev.ai,
        backendFindings: prev.backendFindings,
        fromBackend: true,
      }
    }
    return {
      ...prev,
      status: row.status,
      backendJobId: row.backendJobId ?? prev.backendJobId,
      modality: row.modality ?? prev.modality,
      anatomicalRegion: row.anatomicalRegion ?? prev.anatomicalRegion,
      studyInstanceUid: row.studyInstanceUid ?? prev.studyInstanceUid,
      seriesCount: row.seriesCount ?? prev.seriesCount,
      instanceCount: row.instanceCount ?? prev.instanceCount,
      classificationConfirmed: row.classificationConfirmed ?? prev.classificationConfirmed,
      assignedReviewerId: row.assignedReviewerId,
      assignedReviewerName: row.assignedReviewerName,
      vetName: row.vetName || prev.vetName,
      currentReportVersion: row.currentReportVersion ?? prev.currentReportVersion,
      reportVersionCount: row.reportVersionCount ?? prev.reportVersionCount,
      fromBackend: true,
    }
  })
  const backendIds = new Set(mergedBackend.map((c) => c.id))
  const keptLocal = local.filter((c) => !c.fromBackend && !backendIds.has(c.id) && c.id !== c.backendCaseId)
  const cleaned = keptLocal.filter((c) => !c.backendCaseId || !backendIds.has(c.backendCaseId))
  return [...mergedBackend, ...cleaned]
}
