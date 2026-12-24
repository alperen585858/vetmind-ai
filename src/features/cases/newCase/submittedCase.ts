import { CLINIC } from '../../../shared/demo/clinic'
import { buildAssessment, makeDocument } from '../../../shared/demo/caseTemplates'
import { confidenceLabel, studyLabel } from '../../../shared/lib/displayClean'
import { estimateAnalysisDurationMs } from '../../../shared/lib/analysisProgress'
import { today } from '../../../shared/lib/format'
import { sexLabel, speciesLabel } from '../../../shared/lib/patientLabels'
import type { TranslateFn as Translate } from '../../../i18n'
import type { ClinicalInfo, DicomDemoKind, DicomUploadResponse, NeuroExam, Patient, Priority, VetCase } from '../../../shared/types'
import type { IntakeMode } from '../lib/analysisChannel'
import { instanceCountOf, type UploadFile } from './constants'

export type BuiltAssessment = ReturnType<typeof buildAssessment>

/** Placeholder AI block + draft shown when the backend analysis failed. */
export function failedAssessment(built: BuiltAssessment, errorMessage: string | null | undefined, stamp: string, t: Translate): BuiltAssessment {
  return {
    ...built,
    ai: {
      summary: t('caseResult.failedSummary', { reason: errorMessage ?? 'unknown error' }),
      findings: [],
      differentials: [],
      recommendedTests: [t('caseResult.failedRetry')],
      validation: [{ kind: 'unsupported', text: t('caseResult.failed'), detail: errorMessage ?? 'failed' }],
      model: t('caseResult.model'),
      generatedAt: stamp,
    },
    draft: {
      klinikOzet: t('caseResult.failedTechnique'),
      bulgular: t('caseResult.failedFindings'),
      degerlendirme: errorMessage ?? 'failed',
      ayiriciTanilar: t('caseResult.failedDifferentials'),
      oneriler: t('caseResult.failedRecommendations'),
    },
  }
}

/** Case documents for the store: one DICOM summary document, or one per uploaded file. */
function caseDocuments(
  id: string,
  intakeMode: IntakeMode,
  dicomPreview: DicomUploadResponse | null,
  files: UploadFile[],
  patient: Patient,
  clinical: ClinicalInfo,
  built: BuiltAssessment,
  t: Translate,
): VetCase['documents'] {
  if (intakeMode !== 'dicom') {
    return files.map((f, i) => ({ ...makeDocument(`${id}-d${i}`, f.name, f.type, patient, clinical, built.imaging), size: f.size }))
  }
  if (!dicomPreview?.study) return []
  const classification = dicomPreview.classification
  return [
    {
      ...makeDocument(
        `${id}-dicom`,
        `DICOM study ${dicomPreview.study.study_instance_uid}`,
        'MR Raporu',
        patient,
        clinical,
        built.imaging,
      ),
      size: t('caseResult.imageCount', { count: instanceCountOf(dicomPreview) ?? 0 }),
      rawText: t('caseResult.metadataOnly'),
      extracted: [
        { field: 'StudyInstanceUID', value: dicomPreview.study.study_instance_uid, source: 'DICOM' },
        {
          field: t('caseResult.classification'),
          value: classification
            ? `${studyLabel(t, classification.suggested_modality, classification.suggested_anatomical_region)} (${confidenceLabel(t, classification.confidence)})`
            : '—',
          source: t('caseResult.classifier'),
        },
      ],
    },
  ]
}

export interface SubmittedCaseInput {
  backendCaseId: string
  backendJobId?: string
  backendOutcome: VetCase['backendOutcome']
  backendFindings: VetCase['backendFindings']
  backendDraft: VetCase['backendDraft']
  notAnalyzedReasons?: string[]
  patient: Patient
  clinical: ClinicalInfo
  neuro: NeuroExam
  priority: Priority
  intakeMode: IntakeMode
  dicomPreview: DicomUploadResponse | null
  dicomFiles: File[]
  files: UploadFile[]
  built: BuiltAssessment
  stamp: string
  t: Translate
  /** Signed-in vet's display name. */
  vetName: string
}

/** The store record for a case the backend accepted (non-DICOM channels). */
export function buildSubmittedCase(input: SubmittedCaseInput): VetCase {
  const { backendCaseId, backendOutcome, patient, clinical, built, stamp, intakeMode, dicomPreview, files } = input
  const id = backendCaseId
  return {
    id,
    no: backendCaseId.replace(/^case-/, 'VM-').toUpperCase(),
    patient,
    clinical,
    neuro: input.neuro,
    documents: caseDocuments(id, intakeMode, dicomPreview, files, patient, clinical, built, input.t),
    status: 'isleniyor',
    module: 'Nöroloji',
    priority: input.priority,
    createdAt: today(),
    clinic: CLINIC,
    vetName: input.vetName,
    ai: built.ai,
    aiDraft: built.draft,
    report: { ...built.draft },
    corrections: [],
    timeline: [
      { date: stamp, label: 'caseLog.created', by: input.vetName },
      {
        date: stamp,
        ...(intakeMode === 'dicom'
          ? { label: 'caseLog.dicomIngested', params: { count: instanceCountOf(dicomPreview) ?? input.dicomFiles.length } }
          : { label: 'caseLog.documentsUploaded', params: { count: files.length } }),
        by: input.vetName,
      },
      { date: stamp, label: 'caseLog.outcome', params: { outcome: backendOutcome ?? '—', id: backendCaseId }, by: 'backend' },
    ],
    processingStartedAt: Date.now(),
    backendCaseId,
    backendJobId: input.backendJobId,
    backendOutcome,
    backendFindings: input.backendFindings,
    backendDraft: input.backendDraft,
    notAnalyzedReasons: input.notAnalyzedReasons,
    fromBackend: true,
  }
}

/** Status note, timeline label and toast shown when the (timed) analysis finishes. */
export function completionMessages(outcome: VetCase['backendOutcome'], t: Translate, notAnalyzedReasons?: string[]) {
  const statusNote =
    outcome === 'failed'
      ? t('caseResult.failedNote')
      : outcome === 'unsupported' && !notAnalyzedReasons?.length // with reasons the case page names them
        ? t('caseResult.unsupportedNote')
        : undefined
  const milestone =
    outcome === 'failed'
      ? { label: 'caseLog.analysisFailedNoDraft' }
      : outcome === 'unsupported'
        ? { label: 'caseLog.analysisUnsupported' }
        : { label: 'caseLog.analysisDoneReview', params: { outcome: outcome ?? '—' } }
  const tone: 'error' | 'warning' | 'success' = outcome === 'failed' ? 'error' : outcome === 'unsupported' ? 'warning' : 'success'
  const title =
    t(`caseResult.${outcome === 'failed' ? 'failed' : outcome === 'unsupported' ? 'toManualReview' : 'ready'}`)
  return { statusNote, milestone, tone, title }
}

/** Structured clinical history sent with scenario-based analysis requests. */
export function buildStructuredHistory(patient: Patient, clinical: ClinicalInfo, neuro: NeuroExam, questions: string, t: Translate) {
  return {
    complaint: clinical.complaint || undefined,
    onset: clinical.onset || undefined,
    course: clinical.course || undefined,
    medications: clinical.medications || undefined,
    relevant_history: clinical.history || undefined,
    radiologist_questions: questions || undefined,
    handoff_notes: `${t('newCase.handoffTitle')} · ${speciesLabel(patient.species, t)} · ${patient.breed || '—'} · ${sexLabel(patient.sex, t) || t('newCase.handoffSexUnknown')}${patient.neutered ? ` (${t('newCase.handoffNeutered')})` : ''} · ${patient.weight || '?'} kg`,
    sex: patient.sex || undefined,
    weight_kg: patient.weight > 0 ? patient.weight : undefined,
    neutered: patient.neutered ?? undefined,
    neuro_exam: {
      consciousness: neuro.consciousness,
      gait: neuro.gait,
      limbs: neuro.limbs,
      posturalThoracic: neuro.posturalThoracic,
      posturalPelvic: neuro.posturalPelvic,
      reflexThoracic: neuro.reflexThoracic,
      reflexPelvic: neuro.reflexPelvic,
      cranialNervesStatus: neuro.cranialNervesStatus,
      cranialNerves: neuro.cranialNervesStatus === 'Bulgu var' ? neuro.cranialNerves : [],
      deepPain: neuro.deepPain,
      hyperesthesia: neuro.hyperesthesia,
    },
  }
}

/** Placeholder store record while the background DICOM analysis task (#98) runs. */
export function buildPendingDicomCase(input: {
  pendingId: string
  patient: Patient
  clinical: ClinicalInfo
  neuro: NeuroExam
  priority: Priority
  stamp: string
  instanceCount: number
  demoKind: DicomDemoKind | null
  built: BuiltAssessment
  vetName: string
}): VetCase {
  const { pendingId, built } = input
  return {
    id: pendingId,
    no: pendingId.replace(/^pending-/, 'VM-').toUpperCase(),
    patient: input.patient,
    clinical: input.clinical,
    neuro: input.neuro,
    documents: [],
    status: 'ai_analizi',
    module: 'Nöroloji',
    priority: input.priority,
    createdAt: today(),
    clinic: CLINIC,
    vetName: input.vetName,
    corrections: [],
    timeline: [{ date: input.stamp, label: 'caseLog.preparing', by: input.vetName }],
    processingStartedAt: Date.now(),
    processingMs: estimateAnalysisDurationMs(input.instanceCount),
    dicomDemoKind: input.demoKind ?? undefined,
    instanceCount: input.instanceCount,
    ai: built.ai,
    aiDraft: built.draft,
    report: { ...built.draft },
  }
}
