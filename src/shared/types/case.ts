import type {
  BackendAnatomicalRegion,
  BackendModality,
  BackendSpecies,
  DicomDemoKind,
  DicomStudyMeta,
} from './dicom'
import type { AIAssessment, BackendFindings } from './findings'
import type {
  BackendDraftReport,
  BackendReportVersionSnapshot,
  BackendReportVersionSummary,
  Correction,
  ReportSections,
} from './report'
import type { BackendAttachmentRef, BackendClinicalNoteEntry, BackendInfoRequest } from './workflow'

export type CaseStatus =
  | 'taslak'
  | 'isleniyor'
  | 'ai_analizi'
  | 'uzman_incelemesinde'
  | 'onaylandi'
  | 'reddedildi'
  | 'revizyon'
  /** Mock/FastAPI adapter failure — not an expert-requested revision. */
  | 'analiz_basarisiz'
  /** Unsupported modality/region — manual review, no approvable AI draft. */
  | 'manuel_inceleme'
  /** Draft cancelled by the clinic; kept for the record (#78). */
  | 'iptal'

export type Species = 'Köpek' | 'Kedi' | 'Diğer'
export type Priority = 'STAT' | 'Acil' | 'Yüksek' | 'Normal'
export type Severity = 'Yüksek' | 'Orta' | 'Düşük'
export type DocType = 'MR Raporu' | 'BT Raporu' | 'Laboratuvar Sonucu' | 'Önceki Rapor'
/** Backend value of a DocType (#288); the label above is what the vet sees. */
export const DOC_TYPE_CODE: Record<DocType, string> = {
  'MR Raporu': 'mr_report',
  'BT Raporu': 'ct_report',
  'Laboratuvar Sonucu': 'lab_result',
  'Önceki Rapor': 'prior_report',
}
/** Kind of a document attached to a backend case (PDF / image / text upload, #70). */
export type AttachedDocType = 'PDF' | 'Görsel' | 'Metin' | 'Belge'

export interface Patient {
  name: string
  species: Species
  breed: string
  /** '' = not recorded (never shown as a default). */
  sex: 'Erkek' | 'Dişi' | ''
  /** null = not recorded. */
  neutered: boolean | null
  age: number
  weight: number
  ownerName: string
  ownerPhone: string
}

export interface ClinicalInfo {
  complaint: string
  /** '' = not recorded: the vet did not say, so nothing is shown or assumed. */
  onset: 'Akut' | 'Kronik' | ''
  course: 'Progresif' | 'Stabil' | 'İyileşen' | ''
  history: string
  medications: string
}

/** "Not evaluated" — the vet did not record this item (never read it as a normal finding). */
export type NotEvaluated = 'Değerlendirilmedi'

export interface NeuroExam {
  consciousness: 'Uyanık' | 'Depresif' | 'Stupor' | 'Koma' | NotEvaluated
  gait: 'Normal' | 'Ataksi' | 'Parezi' | 'Pleji' | NotEvaluated
  limbs: string[]
  posturalThoracic: 'Normal' | 'Azalmış' | 'Yok' | NotEvaluated
  posturalPelvic: 'Normal' | 'Azalmış' | 'Yok' | NotEvaluated
  reflexThoracic: 'Normal' | 'Azalmış' | 'Artmış' | NotEvaluated
  reflexPelvic: 'Normal' | 'Azalmış' | 'Artmış' | NotEvaluated
  /** Whether cranial nerves were examined; the abnormal signs are in `cranialNerves`. */
  cranialNervesStatus: 'Normal' | 'Bulgu var' | NotEvaluated
  cranialNerves: string[]
  deepPain: 'Var' | 'Yok' | NotEvaluated
  hyperesthesia: 'Yok' | 'Servikal' | 'Torakolomber' | 'Lumbosakral' | NotEvaluated
}

export interface ExtractedField {
  field: string
  value: string
  source: string
}

export interface CaseDocument {
  id: string
  name: string
  type: DocType | AttachedDocType
  size: string
  pages: number
  rawText: string
  extracted: ExtractedField[]
}

export interface TimelineEvent {
  date: string
  /** A `caseLog.*` text key, shown in the reader's language; any other text is shown as it is. */
  label: string
  params?: Record<string, string | number>
  /** Free text after the label, e.g. the reviewer's comment. */
  detail?: string
  by?: string
}

export interface BackendReviewFeedback {
  reviewer_id: string
  action: string
  comment?: string | null
}

export interface BackendPipelineResult {
  outcome: 'success' | 'partial' | 'unsupported' | 'failed'
  job: { job_id: string; case_id: string; status: string; routed_model_ids: string[]; route_reason?: string | null; error_message?: string | null; not_analyzed_reasons?: string[] }
  findings: BackendFindings | null
  report: BackendDraftReport | null
  messages: string[]
}

export type BackendCasePriority = 'normal' | 'high' | 'urgent' | 'stat'

export interface BackendCaseMessage {
  message_id: string
  case_id: string
  author_id: string
  author_role: string
  body: string
  created_at: string
  unread: boolean
}

export interface ClinicDashboardStats {
  active_cases: number
  awaiting_review: number
  urgent_cases: number
  completed_reports: number
  unread_messages: number
}

export interface BackendStructuredClinicalHistory {
  complaint?: string | null
  onset?: string | null
  course?: string | null
  medications?: string | null
  relevant_history?: string | null
  handoff_notes?: string | null
  radiologist_questions?: string | null
  sex?: string | null
  weight_kg?: number | null
  neutered?: boolean | null
  neuro_exam?: Record<string, string | string[] | boolean | number | null> | null
}

/** Urgent result the radiologist flagged; open until the clinic confirms it. */
export interface BackendCriticalFinding {
  note: string
  flagged_by: string
  flagged_at: string
  report_version?: number | null
  acknowledged_by?: string | null
  acknowledged_at?: string | null
  /** Taken back by a specialist: only the reports approved up to that version still show it. */
  withdrawn_by?: string | null
  withdrawn_at?: string | null
  withdrawn_reason?: string | null
  withdrawn_after_version?: number | null
}

/** Follow-up study the radiologist recommended with the approved report. */
export interface BackendFollowUpPlan {
  due_date: string
  weeks: number
  reason?: string | null
  set_by: string
  set_at: string
  dismissed_by?: string | null
  dismissed_at?: string | null
  dismiss_reason?: string | null
  done_by_case_id?: string | null
  done_at?: string | null
}

export type OutcomeSource = 'surgery' | 'pathology' | 'necropsy' | 'laboratory' | 'course'
export type OutcomeMatch = 'matches' | 'partly' | 'differs' | 'unclear'

/** What was found in the end, told by the clinic. Feedback for the radiologist; the report stays. */
export interface BackendCaseOutcome {
  source: OutcomeSource
  match: OutcomeMatch
  note: string
  recorded_by: string
  recorded_at: string
  report_version?: number | null
}

/** Second radiologist's quality read of an approved report (clinic manager / radiologists only). */
export interface BackendPeerReview {
  reviewer_id: string
  report_version: number
  original_reviewer_id?: string | null
  source: 'sampled' | 'requested'
  requested_by?: string | null
  assigned_at: string
  score?: 'agree' | 'minor' | 'major' | null
  comment?: string | null
  completed_at?: string | null
}

export interface BackendCaseSummary {
  case_id: string
  patient_name: string
  species: BackendSpecies
  breed?: string | null
  patient_age_years?: number | null
  /** Issue #108: clinic patient record. */
  patient_id?: string | null
  complaint?: string | null
  modality: BackendModality
  anatomical_region: BackendAnatomicalRegion
  status: string
  priority?: BackendCasePriority
  assigned_reviewer_id?: string | null
  /** #77: the assigned expert's display name (summary only). */
  assigned_reviewer_name?: string | null
  /** Display name of the vet who submitted the case. */
  submitted_by_name?: string | null
  awaiting_review_since?: string | null
  review_due_at?: string | null
  scenario?: string | null
  created_at: string
  latest_job_id?: string | null
  classification_confirmed?: boolean
  study_instance_uid?: string | null
  series_count?: number | null
  instance_count?: number | null
  owner_subject?: string | null
  clinic_id?: string | null
  referring_clinic?: string | null
  unread_messages?: number
  /** Findings the models of the latest analysis disagree on; null = unknown or not for this role. */
  model_conflicts?: number | null
  report_available_at?: string | null
  report_delivered_at?: string | null
  report_viewed_at?: string | null
  pet_id?: string | null
  pet_owner_subject?: string | null
  owner_contact_name?: string | null
  owner_contact_email?: string | null
  owner_email_consent?: boolean
  owner_email_delivery_status?: string | null
  submission_id?: string | null
  vet_verified?: boolean
  current_report_version?: number | null
  report_version_count?: number
  critical_finding?: BackendCriticalFinding | null
  follow_up?: BackendFollowUpPlan | null
}

export interface BackendCaseRecord {
  case_id: string
  created_at: string
  updated_at: string
  status: string
  patient_name: string
  species: BackendSpecies
  breed?: string | null
  patient_age_years?: number | null
  /** Issue #108: clinic patient record. */
  patient_id?: string | null
  modality: BackendModality
  anatomical_region: BackendAnatomicalRegion
  clinical_history?: string | null
  clinical_history_structured?: BackendStructuredClinicalHistory | null
  priority?: BackendCasePriority
  assigned_reviewer_id?: string | null
  awaiting_review_since?: string | null
  review_due_at?: string | null
  scenario?: string | null
  referring_clinic?: string | null
  /** Phase 5 ownership — null in demo / legacy rows. */
  owner_subject?: string | null
  clinic_id?: string | null
  classification_source?: 'veterinarian' | null
  classification_confirmed: boolean
  latest_job_id?: string | null
  pet_id?: string | null
  pet_owner_subject?: string | null
  owner_contact_name?: string | null
  owner_contact_email?: string | null
  owner_email_consent?: boolean
  owner_email_delivery_status?: string | null
  owner_email_delivery_detail?: string | null
  vet_email_delivery_status?: string | null
  vet_email_delivery_detail?: string | null
  cancel_reason?: string | null
  cancelled_by?: string | null
  cancelled_at?: string | null
  /** First time a specialist saved or started the draft; until then the clinic may withdraw it. */
  review_started_at?: string | null
  submission_id?: string | null
  vet_verified?: boolean
  structured_findings?: BackendFindings | null
  /** Codes: why no real model read the study (manual review). */
  not_analyzed_reasons?: string[]
  draft_report?: BackendDraftReport | null
  /**
   * Embedded on GET /cases/{id} as full snapshots (may omit is_current).
   * List endpoint /report/versions returns summaries with is_current.
   */
  report_versions?: Array<BackendReportVersionSummary | BackendReportVersionSnapshot>
  current_report_version?: number | null
  review_history?: BackendReviewFeedback[]
  messages?: BackendCaseMessage[]
  report_available_at?: string | null
  report_delivered_at?: string | null
  report_viewed_at?: string | null
  /** Radiologist marked this approved report for training (off by default). */
  training_opt_in?: boolean
  dicom_study?: DicomStudyMeta | null
  /** Documents attached to the case (PDF / image / text), with extracted text (#70). */
  document_context?: {
    documents: {
      filename: string
      content_kind: string
      /** The vet's label (mr_report, ct_report, lab_result, prior_report), if given (#288). */
      document_type?: string | null
      extracted_text?: string | null
      text_truncated?: boolean
      char_count?: number
    }[]
  } | null
  dicom_ingest_id?: string | null
  study: {
    study_id?: string | null
    study_instance_uid?: string | null
    description?: string | null
    accession?: string | null
    dicom_available: boolean
    metadata_only?: boolean
    series_count?: number | null
    instance_count?: number | null
    classification_confidence?: string | null
  }
  clinical_notes_log?: BackendClinicalNoteEntry[]
  internal_notes?: BackendClinicalNoteEntry[]
  info_requests?: BackendInfoRequest[]
  attachment_refs?: BackendAttachmentRef[]
  critical_finding?: BackendCriticalFinding | null
  /** Urgent flags that were replaced or withdrawn, oldest first. */
  earlier_critical_findings?: BackendCriticalFinding[]
  follow_up?: BackendFollowUpPlan | null
  outcome?: BackendCaseOutcome | null
  peer_review?: BackendPeerReview | null
}

export interface VetCase {
  id: string
  no: string
  patient: Patient
  clinical: ClinicalInfo
  neuro: NeuroExam
  documents: CaseDocument[]
  status: CaseStatus
  module: string
  priority: Priority
  createdAt: string
  /** Full submission timestamp from the backend (ISO, UTC); createdAt keeps only the day. */
  createdAtIso?: string
  /** Clinic patient record this study belongs to, when linked. */
  patientId?: string
  criticalFinding?: BackendCriticalFinding
  earlierCriticalFindings?: BackendCriticalFinding[]
  followUp?: BackendFollowUpPlan
  outcome?: BackendCaseOutcome
  peerReview?: BackendPeerReview
  clinic: string
  vetName: string
  ai?: AIAssessment
  aiDraft?: ReportSections
  report?: ReportSections
  corrections: Correction[]
  timeline: TimelineEvent[]
  statusNote?: string
  /** Codes: why no real model read the study (manual review). */
  notAnalyzedReasons?: string[]
  approvedBy?: string
  approvedAt?: string
  reportNo?: string
  processingMs?: number
  processingStartedAt?: number
  backendCaseId?: string
  backendJobId?: string
  backendOutcome?: BackendPipelineResult['outcome']
  backendFindings?: BackendFindings
  backendDraft?: BackendDraftReport
  assignedReviewerId?: string
  /** #77: display name of the assigned expert, from the case list. */
  assignedReviewerName?: string
  /** Account that created the case (the referring vet's e-mail); clinic team page. */
  submittedBy?: string
  /** When expert review queue clock started (ISO). */
  awaitingReviewSince?: string
  /** Expert response deadline (ISO). Urgent/STAT=24h, else=48h. */
  reviewDueAt?: string
  handoffNotes?: string
  /** Referring vet's questions for the radiologist (issue #89). */
  radiologistQuestions?: string
  reportVersions?: BackendReportVersionSummary[]
  currentReportVersion?: number
  /** Number of report versions (from list summary); >1 means revised. */
  reportVersionCount?: number
  unreadMessages?: number
  modelConflicts?: number
  reportAvailableAt?: string
  reportDeliveredAt?: string
  reportViewedAt?: string
  /** Approved report marked by the radiologist as training data. */
  trainingOptIn?: boolean
  /** True when this row was loaded/synced from FastAPI (SQLite). */
  fromBackend?: boolean
  /** Status at the time the full backend record (not a list summary) was mapped (#116). */
  detailLoadedStatus?: CaseStatus
  /** Demo fixture kind used at ingest — for case-detail viewer reload (display only). */
  dicomDemoKind?: DicomDemoKind
  /** Imaging metadata from backend summary/record (never invented). */
  modality?: BackendModality | string
  anatomicalRegion?: BackendAnatomicalRegion | string
  classificationSource?: 'veterinarian' | 'dicom' | null
  documentClassificationEditable?: boolean
  /** A sent imaging case whose region/modality the clinic may still correct (re-analysed). */
  imagingClassificationCorrectable?: boolean
  classificationConfirmed?: boolean
  studyInstanceUid?: string
  /** Study → series → instance metadata (full record only); lets the viewer load marked series first. */
  dicomStudy?: DicomStudyMeta | null
  seriesCount?: number
  instanceCount?: number
  /** Phase 14 — pet owner subject (email) for ACL / Sahip display. */
  petOwnerSubject?: string
  petId?: string
  submissionId?: string
  ownerContactName?: string
  ownerContactEmail?: string
  ownerEmailConsent?: boolean
  ownerEmailDeliveryStatus?: string
  ownerEmailDeliveryDetail?: string
  /** Report-ready email to the submitting vet (issue #90). */
  vetEmailDeliveryStatus?: string
  /** Cancelled draft (#78). */
  cancelReason?: string
  cancelledBy?: string
  cancelledAt?: string
  /** A specialist has started the draft: the clinic can no longer withdraw the case. */
  reviewStartedAt?: string
}
