import { Brain, Sparkles, Square } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { regionLabel, studyLabel } from '../../../shared/lib/displayClean'
import { cranialNervesText, isNeuroExamEmpty, neuroItemText, type NeuroPriority } from '../../../shared/lib/neuroExam'
import { neuroValueText } from '../../../shared/lib/neuroValueText'
import { neuteredLabel, sexLabel, speciesLabel } from '../../../shared/lib/patientLabels'
import type { LocalizationHint } from '../../../shared/lib/neuroLocalization'
import { Button } from '../../../shared/ui/Button'
import type {
  ClinicalInfo,
  DicomUploadResponse,
  NeuroExam,
  Patient,
} from '../../../shared/types'
import { useAiSupport } from '../../../shared/hooks/useAiSupport'
import { toBackendSpecies } from '../../../shared/api'
import type { IntakeMode } from '../lib/analysisChannel'
import { DEMO_FIXTURES_ENABLED, NOT_ENTERED, instanceCountOf, PIPELINE_OPTIONS, type PipelineMode, type UploadFile } from './constants'
import { Field, Summary } from './fields'
import { ANALYSIS_MODALITIES, ANALYSIS_REGIONS, missingChoice, unclearParts, usableModality, usableRegion, type ModalityChoice, type RegionChoice } from './studyChoice'
import { hasPatientWarning, type PatientCheck } from '../../../shared/lib/dicomPatientCheck'
import { PatientCheckNotice } from './DicomIntake'

export interface ClassificationChoice {
  acceptSuggestion: boolean
  setAcceptSuggestion: (v: boolean) => void
  overrideModality: ModalityChoice
  setOverrideModality: (v: ModalityChoice) => void
  overrideRegion: RegionChoice
  setOverrideRegion: (v: RegionChoice) => void
}

const PRIORITY_ORDER: readonly NeuroPriority[] = ['normal', 'high', 'urgent', 'stat']
// Labels of the shared ``priority.*`` keys (display values of the Priority type).
const PRIORITY_LABEL: Record<NeuroPriority, string> = { normal: 'Normal', high: 'Yüksek', urgent: 'Acil', stat: 'STAT' }

export function SummaryStep({
  patient,
  clinical,
  radiologistQuestions,
  neuro,
  hint,
  intakeMode,
  setIntakeMode,
  files,
  dicomFiles,
  dicomPreview,
  pipeline,
  setPipeline,
  classification,
  submitting,
  patientStepReady,
  consentMissing = false,
  goToStep,
  onPreviewMetadata,
  onSubmit,
  onStop,
  patientCheck,
  suggestedPriority,
  priorityChoice,
  setPriorityChoice,
}: {
  patient: Patient
  clinical: ClinicalInfo
  radiologistQuestions: string
  neuro: NeuroExam
  hint: LocalizationHint | null
  intakeMode: IntakeMode
  setIntakeMode: (m: IntakeMode) => void
  files: UploadFile[]
  dicomFiles: File[]
  dicomPreview: DicomUploadResponse | null
  pipeline: PipelineMode
  setPipeline: (p: PipelineMode) => void
  classification: ClassificationChoice
  submitting: boolean
  patientStepReady: boolean
  /** Images to send but the clinical-use box on the images step is not ticked yet. */
  consentMissing?: boolean
  goToStep: (step: number) => void
  onPreviewMetadata: () => void
  onSubmit: () => void
  onStop: () => void
  patientCheck: PatientCheck
  /** From the neuro exam; the vet may pick another urgency (e.g. trauma, dyspnoea). */
  suggestedPriority: NeuroPriority
  priorityChoice: NeuroPriority | null
  setPriorityChoice: (p: NeuroPriority | null) => void
}) {
  const { t, locale } = useLocale()
  const nv = (value: string) => neuroValueText(value, locale)
  const notEntered = nv(NOT_ENTERED)
  const item = (value: string | null | undefined) => nv(neuroItemText(value, NOT_ENTERED))
  const none = t('cases.detail.none')
  const instanceCount = instanceCountOf(dicomPreview)
  const choiceMissing =
    pipeline === 'dicom_metadata' &&
    missingChoice(dicomPreview, { modality: classification.overrideModality, region: classification.overrideRegion }) !== null
  // Documents alone do not name the region or modality yet; the species can still decide.
  const suggestion = pipeline === 'dicom_metadata' && !dicomPreview?.blocked ? dicomPreview?.classification : null
  const accepted = classification.acceptSuggestion && suggestion
  const { support, moduleIds } = useAiSupport({
    species: toBackendSpecies(patient.species),
    region: (accepted ? usableRegion(suggestion.suggested_anatomical_region) : suggestion && classification.overrideRegion) || '',
    modality: (accepted ? usableModality(suggestion.suggested_modality) : suggestion && classification.overrideModality) || '',
  })
  return (
    <div className="animate-fade-up space-y-5">
      <h2 className="text-lg font-semibold text-navy-900">{t('cases.stepSummary')}</h2>
      {intakeMode === 'dicom' && hasPatientWarning(patientCheck) && (
        <PatientCheckNotice check={patientCheck} formName={patient.name} formSpecies={patient.species} onEditPatient={() => goToStep(0)} />
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Summary title={t('cases.stepPatient')} editLabel={t('common.edit')} onEdit={() => goToStep(0)} rows={[
          [t('cases.patient'), `${patient.name || '—'} (${speciesLabel(patient.species, t)})`],
          [t('newCase.sumBreed'), patient.breed || '—'],
          [t('cases.detail.rowSex'), [sexLabel(patient.sex, t), patient.neutered == null ? '' : neuteredLabel(patient.neutered, t)].filter(Boolean).join(', ') || none],
          [t('cases.detail.rowAgeWeight'), t('newCase.sumAgeWeightValue', { age: patient.age, weight: patient.weight })],
          [t('newCase.sumOwner'), patient.ownerName.trim() || '—'],
        ]} />
        <Summary title={t('cases.stepClinical')} editLabel={t('common.edit')} onEdit={() => goToStep(1)} rows={[
          [t('newCase.complaint'), clinical.complaint || '—'],
          [t('newCase.radiologistQuestions'), radiologistQuestions.trim() || '—'],
          [t('newCase.sumOnsetCourse'), [clinical.onset, clinical.course].filter(Boolean).map(nv).join(' · ') || none],
          [t('newCase.history'), clinical.history || '—'],
          [t('newCase.medications'), clinical.medications || '—'],
        ]} />
        <Summary title={t('cases.stepNeuro')} editLabel={t('common.edit')} onEdit={() => goToStep(2)} rows={
          isNeuroExamEmpty(neuro)
            ? [[t('newCase.sumNeuroExam'), t('newCase.sumNeuroEmpty')]]
            : [
                [t('cases.detail.rowConsciousness'), item(neuro.consciousness)],
                [t('newCase.neuroGait'), `${item(neuro.gait)}${neuro.limbs.length ? ` (${neuro.limbs.map(nv).join(', ')})` : ''}`],
                [t('newCase.sumPostural'), `${item(neuro.posturalThoracic)} / ${item(neuro.posturalPelvic)}`],
                [t('newCase.sumReflexes'), `${item(neuro.reflexThoracic)} / ${item(neuro.reflexPelvic)}`],
                [t('newCase.neuroCranial'), cranialNervesText(neuro, NOT_ENTERED).split(', ').map(nv).join(', ') || notEntered],
                [t('newCase.neuroDeepPain'), item(neuro.deepPain)],
                [t('newCase.sumHyperesthesia'), item(neuro.hyperesthesia)],
                [t('newCase.sumLocalisation'), hint?.region ?? '—'],
              ]
        } />
        <Summary
          title={intakeMode === 'dicom' ? `DICOM (${dicomFiles.length || instanceCount || 0})` : t('newCase.sumStudies', { count: files.length })}
          editLabel={t('common.edit')}
          onEdit={() => goToStep(3)}
          rows={
            intakeMode === 'dicom'
              ? dicomPreview?.study
                ? [
                    ['Study UID', dicomPreview.study.study_instance_uid],
                    ['Series / Instance', `${dicomPreview.study.series.length} / ${instanceCount}`],
                    [
                      t('newCase.sumClassification'),
                      dicomPreview.classification
                        ? `${dicomPreview.classification.suggested_modality} / ${dicomPreview.classification.suggested_anatomical_region} (${dicomPreview.classification.confidence})`
                        : dicomPreview.blocked
                          ? t('newCase.sumBlocked')
                          : t('newCase.sumNotPreviewed'),
                    ],
                  ]
                : dicomFiles.length
                  ? dicomFiles.map((f) => ['DICOM', f.name])
                  : [['—', t('newCase.sumNoDicom')]]
              : files.length
                ? files.map((f) => [f.type, f.name])
                : [['—', t('newCase.sumNoDocuments')]]
          }
        />
      </div>
      {/* Test scenarios (model failure, conflicting outputs …) are demo/dev only (#80).
          For vets the channel follows the upload: DICOM → DICOM path, documents → document path. */}
      {DEMO_FIXTURES_ENABLED && (
        <div className="rounded-xl border border-dashed border-slate-300 p-4">
          <p className="mb-2 text-sm font-semibold text-navy-900">{t('newCase.pipelineTitle')}</p>
          <p className="mb-3 text-xs text-slate-500">{t('newCase.pipelineHint')}</p>
          <div className="flex flex-wrap gap-2">
            {PIPELINE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setPipeline(opt.id)
                  if (opt.id === 'dicom_metadata') setIntakeMode('dicom')
                }}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium ring-1 ring-inset ${pipeline === opt.id ? 'bg-navy-900 text-white ring-navy-900' : 'bg-white text-navy-700 ring-slate-300 hover:bg-slate-50'}`}
              >
                {locale === 'en' ? opt.labelEn ?? opt.label : opt.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {pipeline === 'dicom_metadata' && (
        <ClassificationPanel
          dicomPreview={dicomPreview}
          canPreview={!submitting && dicomFiles.length > 0}
          onPreviewMetadata={onPreviewMetadata}
          choice={classification}
        />
      )}
      <fieldset className="rounded-xl border border-slate-200 p-4">
        <legend className="px-1 text-sm font-semibold text-navy-900">{t('newCase.priorityTitle')}</legend>
        <p className="mb-3 text-xs text-slate-600">
          {t('newCase.priorityHint', { level: t(`priority.${PRIORITY_LABEL[suggestedPriority]}`) })}
        </p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('newCase.priorityTitle')}>
          {PRIORITY_ORDER.map((p) => {
            const selected = (priorityChoice ?? suggestedPriority) === p
            return (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setPriorityChoice(p === suggestedPriority ? null : p)}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium ring-1 ring-inset focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600 ${selected ? 'bg-navy-900 text-white ring-navy-900' : 'bg-white text-navy-700 ring-slate-300 hover:bg-slate-50'}`}
              >
                {t(`priority.${PRIORITY_LABEL[p]}`)}
              </button>
            )
          })}
        </div>
      </fieldset>
      <div className="flex flex-col items-start gap-4 rounded-xl border border-navy-100 bg-navy-50/60 p-5 md:flex-row md:items-center">
        <Brain className="h-8 w-8 shrink-0 text-teal-600" />
        <p className="flex-1 text-sm text-navy-800">
          {support
            ? t(`aiModules.${support}`, { modules: moduleIds.map((id) => t(`aiModules.name.${id}`)).join(', ') })
            : t('newCase.sumSubmitNote')}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="lg"
            onClick={onSubmit}
            disabled={
              !patientStepReady ||
              submitting ||
              choiceMissing ||
              consentMissing ||
              (pipeline === 'dicom_metadata' && Boolean(dicomPreview?.blocked))
            }
            icon={<Sparkles className="h-4 w-4" />}
          >
            {submitting ? t('dicom.processing') : support === 'unsupported' ? t('aiModules.send') : pipeline === 'dicom_metadata' ? t('cases.submitAnalyze') : t('cases.submitAiReview')}
          </Button>
          {patientStepReady && consentMissing && (
            <button type="button" className="text-xs font-medium text-rose-700 hover:underline" onClick={() => goToStep(3)}>
              {t('newCase.consentRequired')}
            </button>
          )}
          {!patientStepReady && (
            <button type="button" className="text-xs font-medium text-rose-700 hover:underline" onClick={() => goToStep(0)}>
              {t('cases.fillRequired')}
            </button>
          )}
          {submitting && (
            <Button size="lg" variant="secondary" icon={<Square className="h-4 w-4" />} onClick={onStop}>
              {t('cases.processing.stopAnalysis')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

function ClassificationPanel({
  dicomPreview,
  canPreview,
  onPreviewMetadata,
  choice,
}: {
  dicomPreview: DicomUploadResponse | null
  canPreview: boolean
  onPreviewMetadata: () => void
  choice: ClassificationChoice
}) {
  const { t } = useLocale()
  const unclear = unclearParts(dicomPreview)
  const missing = missingChoice(dicomPreview, { modality: choice.overrideModality, region: choice.overrideRegion })
  return (
    <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-4">
      <p className="mb-2 text-sm font-semibold text-navy-900">{t('newCase.classificationTitle')}</p>
      <p className="mb-3 text-xs text-slate-600">{t('newCase.classificationHint')}</p>
      {!dicomPreview && (
        <div className="mb-3 flex flex-wrap gap-2">
          <Button variant="secondary" disabled={!canPreview} onClick={onPreviewMetadata}>
            {t('newCase.previewMetadata')}
          </Button>
        </div>
      )}
      {dicomPreview?.classification && !dicomPreview.blocked && (
        <>
          {unclear.modality || unclear.region ? (
            <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
              {missing && <strong>{t(missing)} </strong>}
              {t('newCase.suggestionUnclearHint')}
            </p>
          ) : (
            <label className="mb-3 flex items-center gap-2 text-sm text-navy-800">
              <input type="checkbox" checked={choice.acceptSuggestion} onChange={(e) => choice.setAcceptSuggestion(e.target.checked)} />
              {t('newCase.acceptSuggestion')} ({studyLabel(t, dicomPreview.classification.suggested_modality, dicomPreview.classification.suggested_anatomical_region)})
            </label>
          )}
          {!choice.acceptSuggestion && (
            <div className="mb-3 grid gap-3 sm:grid-cols-2">
              <Field label={t('newCase.overrideModality')}>
                <select className="input" value={choice.overrideModality} onChange={(e) => choice.setOverrideModality(e.target.value as ModalityChoice)}>
                  {unclear.modality && <option value="" disabled>{t('newCase.modalityPlaceholder')}</option>}
                  {ANALYSIS_MODALITIES.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </Field>
              <Field label={t('newCase.overrideRegion')}>
                <select className="input" value={choice.overrideRegion} onChange={(e) => choice.setOverrideRegion(e.target.value as RegionChoice)}>
                  {unclear.region && <option value="" disabled>{t('newCase.regionPlaceholder')}</option>}
                  {ANALYSIS_REGIONS.map((r) => (
                    <option key={r} value={r}>
                      {regionLabel(t, r)}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          <ul className="list-disc space-y-1 pl-5 text-xs text-slate-600">
            {dicomPreview.classification.rationale.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </>
      )}
      {dicomPreview?.blocked && (
        <p className="text-sm text-rose-700">{dicomPreview.block_reason ?? 'Ingest engellendi; onaylanamaz.'}</p>
      )}
    </div>
  )
}
