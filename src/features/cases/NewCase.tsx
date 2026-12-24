import { useEffect, useMemo, useRef, useState } from 'react'
import { followUpComplaint, readFollowUpPrefill } from '../../shared/lib/followUpPrefill'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { ArrowLeft, ArrowRight, Sparkles } from 'lucide-react'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Card } from '../../shared/ui/Card'
import { AiQuotaNotice } from '../../shared/ui/AiQuotaNotice'
import { PageHeader } from '../../shared/ui/PageHeader'
import { Button } from '../../shared/ui/Button'
import { StepIndicator } from '../../shared/ui/StepIndicator'
import { SAMPLE_FORM } from '../../shared/demo/clinic'
import { neuroPriority, type NeuroPriority } from '../../shared/lib/neuroExam'
import { buildAssessment } from '../../shared/demo/caseTemplates'
import { localize } from '../../shared/lib/neuroLocalization'
import { nowStamp } from '../../shared/lib/format'
import { AI_PHASE_START, PIPELINE_MS } from '../../shared/lib/pipeline'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { validateDicomSelectionAsync } from '../../shared/lib/dicomFolder'
import { setAnalyzeHandoff } from '../../shared/lib/analyzeHandoff'
import { summarizeSelection, type SelectionSummary } from '../../shared/lib/dicomIntakeSummary'
import { checkPatientMatch } from '../../shared/lib/dicomPatientCheck'
import { DICOM_PATIENT_FIELDS, fillPatientFromDicom, patientFromDicom, type DicomPatient, type DicomPatientField } from '../../shared/lib/dicomPatientFill'
import { matchingPatientId } from '../../shared/lib/patientIdentity'
import { usePatientLink } from './newCase/usePatientLink'
import { PatientLinkNotice } from './newCase/PatientLinkNotice'
import {
  PollingCancelledError,
  createAndAnalyzeCase,
  draftToSections,
  pipelineToAssessment,
  confirmDocumentAndAnalyze,
  createPatient,
  getPatient,
  getDicomIngestion,
  toBackendSpecies,
  uploadDicomDemo,
  uploadDicomFiles,
  uploadDocuments,
} from '../../shared/api'
import { DocumentClassificationFields } from './DocumentClassificationFields'
import { caseStatusFromBackendOutcome } from '../../shared/lib/caseStatusMap'
import { autoAnalysisChannel, type IntakeMode } from './lib/analysisChannel'
import {
  DEMO_FIXTURES_ENABLED,
  EMPTY_CLINICAL,
  EMPTY_NEURO,
  EMPTY_PATIENT,
  STEP_KEYS,
  formatFileSize,
  guessType,
  instanceCountOf,
  type PipelineMode,
  type UploadFile,
} from './newCase/constants'
import { PatientStep } from './newCase/PatientStep'
import { measuresValid } from './newCase/measures'
import { ClinicalStep } from './newCase/ClinicalStep'
import { NeuroStep } from './newCase/NeuroStep'
import { DocumentIntake } from './newCase/DocumentIntake'
import { DemoQuickFill, UploadStep } from './newCase/UploadStep'
import { DicomIntake } from './newCase/DicomIntake'
import { SummaryStep } from './newCase/SummaryStep'
import { useDicomViewerState } from '../../shared/hooks/useDicomViewerState'
import { missingChoice, unclearParts, usableModality, usableRegion, type ModalityChoice, type RegionChoice } from './newCase/studyChoice'
import { sampleForm } from './newCase/sampleForms'
import { buildPendingDicomCase, buildStructuredHistory, buildSubmittedCase, completionMessages, failedAssessment } from './newCase/submittedCase'
import { pacsIngestionToPreview, pacsSpecies } from '../../shared/lib/pacsStudy'
import type {
  BackendAnatomicalRegion,
  BackendModality,
  ClinicalInfo,
  DicomDemoKind,
  DicomUploadResponse,
  NeuroExam,
  Patient,
  Priority,
  VetCase,
} from '../../shared/types'
import { DOC_TYPE_CODE } from '../../shared/types'

export default function NewCase() {
  const { addCase, pushToast, updateCase, user } = useApp()
  const vetName = user?.name ?? ''
  const { t, locale } = useLocale()
  const nav = useLocalizedNavigate()
  const steps = useMemo(() => STEP_KEYS.map((key) => t(key)), [t])
  const [documentModality, setDocumentModality] = useState<BackendModality>('OTHER')
  const [documentRegion, setDocumentRegion] = useState<BackendAnatomicalRegion>('UNKNOWN')
  const [step, setStep] = useState(0)
  // null = follow the neuro exam suggestion (neuroPriority).
  const [priorityChoice, setPriorityChoice] = useState<NeuroPriority | null>(null)
  const [patient, setPatient] = useState<Patient>(EMPTY_PATIENT)
  const patientRef = useRef(patient)
  patientRef.current = patient
  // Questions the referring vet wants the radiologist to answer (issue #89).
  const [radiologistQuestions, setRadiologistQuestions] = useState('')
  const [clinical, setClinical] = useState<ClinicalInfo>(EMPTY_CLINICAL)
  const [neuro, setNeuro] = useState<NeuroExam>(EMPTY_NEURO)
  const [files, setFiles] = useState<UploadFile[]>([])
  const [intakeMode, setIntakeMode] = useState<IntakeMode>('dicom')
  const [dicomFiles, setDicomFilesState] = useState<File[]>([])
  const dicomFilesRef = useRef<File[]>([])
  const setDicomFiles = (value: File[] | ((previous: File[]) => File[])) => {
    dicomFilesRef.current = typeof value === 'function' ? value(dicomFilesRef.current) : value
    setDicomFilesState(dicomFilesRef.current)
  }
  const dicomSelectionVersion = useRef(0)
  /** Latest metadata preview request; older replies are discarded. */
  const previewRequest = useRef(0)
  const [pendingDicomChecks, setPendingDicomChecks] = useState(0)
  const [dicomPreview, setDicomPreview] = useState<DicomUploadResponse | null>(null)
  const [selectionSummary, setSelectionSummary] = useState<SelectionSummary | null>(null)
  const [pendingDemoKind, setPendingDemoKind] = useState<DicomDemoKind | null>(null)
  const [acceptSuggestion, setAcceptSuggestion] = useState(true)
  const [overrideModality, setOverrideModality] = useState<ModalityChoice>('')
  const [overrideRegion, setOverrideRegion] = useState<RegionChoice>('')
  const [pipeline, setPipeline] = useState<PipelineMode>('dicom_metadata')
  const [submitting, setSubmitting] = useState(false)
  // Share of the metadata-preview upload sent, 0–100 (null when not uploading files).
  const [previewUploadPct, setPreviewUploadPct] = useState<number | null>(null)
  // Same acknowledgement the old "DICOM Yükle" page required before AI analysis (#79).
  const [imagingConsent, setImagingConsent] = useState(false)
  const submitAbortRef = useRef<AbortController | null>(null)

  // The profile link is a default. Any explicit choice in this wizard takes precedence.
  const patientEdited = useRef(false)
  /** Fields the vet typed or chose (or a record / sample set): the DICOM files never replace them. */
  const touchedFields = useRef(new Set<keyof Patient>())
  const touchAllFields = () => {
    for (const k of Object.keys(EMPTY_PATIENT) as (keyof Patient)[]) touchedFields.current.add(k)
  }
  const P = <K extends keyof Patient>(k: K, v: Patient[K]) => {
    patientEdited.current = true
    touchedFields.current.add(k)
    setPatient((p) => ({ ...p, [k]: v }))
  }
  const patientLink = usePatientLink(patient, setPatient)
  const { linkedPatient, setLinkedPatient, pickPatient } = patientLink
  const selectPatient = (record: Parameters<typeof pickPatient>[0]) => {
    patientEdited.current = true
    if (record) touchAllFields()
    pickPatient(record)
  }
  /** Chosen patient, or a new record for this animal. Never blocks the case if it fails. */
  const ensurePatientId = async (): Promise<string | null> => {
    if (linkedPatient) return matchingPatientId(patient, linkedPatient)
    try {
      const created = await createPatient({
        name: patient.name.trim(),
        species: toBackendSpecies(patient.species),
        breed: patient.breed.trim() || null,
        sex: patient.sex,
      })
      setLinkedPatient(created)
      return created.patient_id
    } catch {
      return null
    }
  }
  const C = <K extends keyof ClinicalInfo>(k: K, v: ClinicalInfo[K]) => setClinical((c) => ({ ...c, [k]: v }))

  const hint = localize(neuro, clinical, locale)

  const viewer = useDicomViewerState(dicomFiles)
  // Fill empty fields on the patient step after all headers are ready. Later in the wizard,
  // retract stale auto-filled fields rather than silently retaining the previous animal's data.
  const [dicomFilled, setDicomFilled] = useState<DicomPatientField[]>([])
  const dicomOwned = useRef<DicomPatient>({})
  useEffect(() => {
    if (viewer.headersLoading || pendingDicomChecks > 0) return
    const found = patientFromDicom(viewer.headers)
    const result = fillPatientFromDicom(patientRef.current, found, {
      touched: touchedFields.current,
      speciesOpen: !touchedFields.current.has('species'),
      previous: dicomOwned.current,
      empty: EMPTY_PATIENT,
      // Outside patient review, only remove auto-filled values contradicted by the files.
      // New values can be filled when the vet returns to the patient step.
      retractOnly: step !== 0,
    })
    dicomOwned.current = result.filled
    // Set state only on a real change: the hook may hand over an equal list on every render.
    const fields = DICOM_PATIENT_FIELDS.filter((f) => f in result.filled)
    setDicomFilled((prev) => (prev.length === fields.length && prev.every((f, i) => f === fields[i]) ? prev : fields))
    if (result.patient !== patientRef.current) setPatient(result.patient)
  }, [viewer.headers, viewer.headersLoading, pendingDicomChecks, step])
  const patientCheck = useMemo(
    // Headers cover every picked file; decoded frames are only the viewer's budget.
    () => checkPatientMatch({ name: patient.name, species: patient.species }, viewer.headers),
    [patient.name, patient.species, viewer.headers],
  )

  const resetSelectionChecks = () => {
    dicomSelectionVersion.current += 1
    setPendingDicomChecks(0)
    setSelectionSummary(null)
    setPendingDemoKind(null)
  }

  const clearDicomFiles = () => {
    setDicomPreview(null)
    resetSelectionChecks()
    setDicomFiles([])
    viewer.resetSelection()
  }

  /** Demo fixture: fill the form and switch to the document / scenario channel. */
  const applyDemoForm = (
    form: { patient: Patient; clinical: ClinicalInfo; neuro: NeuroExam },
    mode: PipelineMode,
    demoFiles: UploadFile[],
    toast: { title: string; body: string },
  ) => {
    selectPatient(null)
    setPipeline(mode)
    setIntakeMode('documents')
    setDicomPreview(null)
    resetSelectionChecks()
    setDicomFiles([])
    touchAllFields()
    setPatient(form.patient)
    setClinical(form.clinical)
    setNeuro(form.neuro)
    setFiles(demoFiles)
    pushToast({ tone: 'info', ...toast })
  }

  const fillSample = () =>
    applyDemoForm(sampleForm('document', locale), 'document_context', SAMPLE_FORM.files.map((f, i) => ({ ...f, id: `s${i}` })), {
      title: t('newCase.toastSampleFilled'),
      body: t('newCase.toastSampleBody'),
    })

  const fillBrainBackend = () =>
    applyDemoForm(
      sampleForm('brain', locale),
      'brain_mri_suspected',
      [{ id: 'brain-placeholder', name: 'synthetic_brain_mri_metadata.json', type: 'MR Raporu', size: '1 KB' }],
      { title: 'Brain MRI', body: t('newCase.toastSampleFilled') },
    )

  const fillCervicalBackend = () =>
    applyDemoForm(
      sampleForm('cervical', locale),
      'cervical_mri_suspected',
      [{ id: 'cerv-placeholder', name: 'synthetic_cervical_mri_metadata.json', type: 'MR Raporu', size: '1 KB' }],
      { title: 'Cervical MRI', body: t('newCase.toastSampleFilled') },
    )

  const fillDicomDemo = (kind: DicomDemoKind) => {
    selectPatient(null)
    setPipeline('dicom_metadata')
    setIntakeMode('dicom')
    resetSelectionChecks()
    setDicomFiles([])
    setDicomPreview(null)
    setPendingDemoKind(kind)
    const sample = sampleForm(
      kind === 'cervical_mri' ? 'cervical' : kind === 'thorax_xr' ? 'thorax' : kind === 'brain_ct' ? 'brainCt' : 'brain',
      locale,
    )
    touchAllFields()
    setPatient(sample.patient)
    setClinical(sample.clinical)
    setNeuro(sample.neuro)
    setFiles([])
    const titles: Record<DicomDemoKind, string> = {
      brain_mri: 'DICOM · Brain MRI',
      cervical_mri: 'DICOM · Cervical MRI',
      thoracolumbar_mri: 'DICOM · Thoracolumbar MRI',
      brain_ct: 'DICOM · Brain CT',
      thorax_xr: 'DICOM · Thorax XR',
    }
    pushToast({
      tone: 'info',
      title: titles[kind],
      body: t('newCase.toastSampleNext'),
    })
    setStep(4)
  }

  const addFiles = (list: FileList | null) => {
    if (!list) return
    const added = Array.from(list).map((f) => ({
      id: `${f.name}-${f.lastModified}-${Math.random()}`,
      name: f.name,
      type: guessType(f.name),
      size: formatFileSize(f.size),
      file: f,
    }))
    setFiles((fs) => [...fs, ...added])
  }

  const addDicomFiles = async (list: FileList | File[] | Promise<File[]> | null) => {
    if (!list) return
    const version = dicomSelectionVersion.current
    setPendingDicomChecks((n) => n + 1)
    try {
      // Snapshot FileList before the asynchronous content check. A dropped folder
      // arrives as a promise: it is still being read while counted as pending.
      let incoming: File[]
      try {
        incoming = list instanceof Promise ? await list : Array.from(list)
      } catch (err) {
        if (version !== dicomSelectionVersion.current) return
        pushToast({ tone: 'error', title: t('newCase.folderReadFailed'), body: toastErrorBody(err, t) })
        return
      }
      // A concurrent addition can change which files fit. Recheck the original
      // candidates against the new budget, including any previously skipped ones.
      while (version === dicomSelectionVersion.current) {
        const existing = dicomFilesRef.current
        const result = await validateDicomSelectionAsync(incoming, existing)
        if (version !== dicomSelectionVersion.current) return
        if (existing !== dicomFilesRef.current) continue
        const added = result.accepted.length - existing.length
        if (added > 0) {
          setDicomPreview(null)
          setPendingDemoKind(null)
          setDicomFiles(result.accepted)
        }
        setSelectionSummary(summarizeSelection(added, result.rejected))
        return
      }
    } finally {
      if (version === dicomSelectionVersion.current) setPendingDicomChecks((n) => n - 1)
    }
  }

  const choiceMissing = missingChoice(dicomPreview, { modality: overrideModality, region: overrideRegion })

  const applyClassificationDefaults = (upload: DicomUploadResponse) => {
    if (!upload.classification) return
    const unclear = unclearParts(upload)
    setAcceptSuggestion(!unclear.modality && !unclear.region)
    setOverrideModality(usableModality(upload.classification.suggested_modality))
    setOverrideRegion(usableRegion(upload.classification.suggested_anatomical_region))
  }
  // Opened from a patient record ("Yeni tetkik gönder", ?hasta=<patient_id>): start with that animal.
  const [hastaId] = useState(() =>
    typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('hasta'),
  )
  useEffect(() => {
    if (!hastaId) return
    let cancelled = false
    getPatient(hastaId)
      .then((record) => {
        if (!cancelled && !patientEdited.current) {
          touchAllFields()
          pickPatient(record)
        }
      })
      .catch(() => {
        /* Unknown or not visible: the vet simply fills in the form. */
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the id in the URL
  }, [hastaId])
  // Opened from "Send follow-up study": the complaint starts with the earlier case and the
  // specialist's reason for the control (router state, never the URL). Typed text wins.
  const [followUp] = useState(() =>
    // React Router keeps navigation state under history.state.usr.
    typeof window === 'undefined' ? null : readFollowUpPrefill((window.history?.state as { usr?: unknown } | null)?.usr),
  )
  useEffect(() => {
    if (!followUp) return
    const line = followUpComplaint(followUp, t)
    setClinical((c) => (c.complaint.trim() ? c : { ...c, complaint: line }))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the state it was opened with
  }, [followUp])
  // Opened from "Studies from the PACS" (?pacs=<ingest_id>): the images are already on the
  // server, so fill in the animal and the classification and skip the upload.
  const [pacsIngestId] = useState(() =>
    typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('pacs'),
  )
  useEffect(() => {
    if (!pacsIngestId) return
    let cancelled = false
    getDicomIngestion(pacsIngestId)
      .then((record) => {
        if (cancelled) return
        setIntakeMode('dicom')
        setPipeline('dicom_metadata')
        touchedFields.current.add('species')
        setPatient((p) => ({
          ...p,
          name: p.name || record.patient_name,
          species: pacsSpecies(record.species),
          breed: p.breed || (record.breed ?? ''),
        }))
        if (record.clinical_history) setClinical((c) => (c.history ? c : { ...c, history: record.clinical_history ?? '' }))
        const preview = pacsIngestionToPreview(record)
        setDicomPreview(preview)
        applyClassificationDefaults(preview)
        pushToast({ tone: 'info', title: t('pacs.openedTitle'), body: t('pacs.openedBody') })
      })
      .catch((err) => {
        if (!cancelled) pushToast({ tone: 'error', title: t('pacs.openFailed'), body: toastErrorBody(err, t) })
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per study id
  }, [pacsIngestId])


  const previewDicomMetadata = async (kind?: DicomDemoKind) => {
    if (!patient.name.trim()) {
      pushToast({ tone: 'warning', title: t('newCase.patientNameRequired'), body: t('newCase.patientNameRequiredBody') })
      return
    }
    // The preview's ingest_id becomes the case's images on submit. A reply that
    // arrives after the selection changed describes other files: never keep it.
    const request = ++previewRequest.current
    const sentFiles = dicomFilesRef.current
    const isCurrent = () => request === previewRequest.current && sentFiles === dicomFilesRef.current
    setSubmitting(true)
    try {
      const history = `${clinical.complaint}\n${clinical.history}`.trim()
      const upload = kind
        ? await uploadDicomDemo({
            kind,
            patientName: patient.name,
            species: patient.species,
            breed: patient.breed,
            clinicalHistory: history,
          })
        : await uploadDicomFiles({
            files: sentFiles,
            patientName: patient.name,
            species: patient.species,
            breed: patient.breed,
            clinicalHistory: history,
            onUploadProgress: (loaded, total) => {
              if (request === previewRequest.current) setPreviewUploadPct(Math.floor((loaded / total) * 100))
            },
          })
      if (!isCurrent()) {
        if (request === previewRequest.current) {
          pushToast({ tone: 'info', title: t('newCase.previewStale'), body: t('newCase.previewStaleBody') })
        }
        return
      }
      setDicomPreview(upload)
      applyClassificationDefaults(upload)
      if (upload.blocked) {
        pushToast({ tone: 'error', title: t('newCase.toastDicomBlocked'), body: upload.block_reason ?? t('dicom.validationError') })
      } else {
        pushToast({
          tone: 'success',
          title: t('newCase.toastClassificationReady'),
          body: t('newCase.toastClassificationReadyBody'),
        })
      }
    } catch (err) {
      if (isCurrent()) pushToast({ tone: 'error', title: t('dicom.uploadFailed'), body: toastErrorBody(err, t) })
    } finally {
      if (request === previewRequest.current) {
        setSubmitting(false)
        setPreviewUploadPct(null)
      }
    }
  }

  // Only the patient's name and species are required; owner details are optional (issue #88).
  const patientStepReady =
    Boolean(patient.name.trim() && patient.species) && measuresValid(patient) && !patientLink.conflict && !patientLink.saving
  const canNext = step !== 0 || patientStepReady

  const submit = async () => {
    // Guard all channels, including calls made after skipping directly to the summary.
    if (pendingDicomChecks > 0 || viewer.headersLoading) return
    if (!patientStepReady) {
      setStep(0)
      return
    }
    const stamp = nowStamp()
    const loc = localize(neuro, clinical, locale)
    // The vet's choice wins; otherwise the exam's suggestion.
    const triage = priorityChoice ?? neuroPriority(neuro)
    const priority: Priority =
      triage === 'stat' ? 'STAT' : triage === 'urgent' ? 'Acil' : triage === 'high' ? 'Yüksek' : 'Normal'

    let built = buildAssessment(loc?.template ?? 'ivdd', patient, neuro, stamp, locale)
    let backendCaseId: string
    let backendJobId: string | undefined
    let backendOutcome: VetCase['backendOutcome']
    let backendFindings: VetCase['backendFindings']
    let backendDraft: VetCase['backendDraft']
    let notAnalyzedReasons: string[] | undefined

    submitAbortRef.current?.abort()
    const controller = new AbortController()
    submitAbortRef.current = controller
    setSubmitting(true)
    try {
      const questions = radiologistQuestions.trim()
      const history = [clinical.complaint, clinical.history, questions ? `${t('newCase.radiologistQuestions')}:\n${questions}` : '']
        .filter((part) => part.trim())
        .join('\n')
        .trim()
      const ownerName = patient.ownerName.trim() || undefined
      // Every refusal comes before anything is written: a refused submit leaves no patient (#284).
      if (pipeline === 'dicom_metadata') {
        if (dicomFiles.length === 0 && !pendingDemoKind && !(dicomPreview && !dicomPreview.blocked)) {
          setSubmitting(false)
          pushToast({ tone: 'warning', title: t('newCase.dicomRequired'), body: t('dicom.needDcmFirst') })
          return
        }
        if (!imagingConsent) {
          setSubmitting(false)
          pushToast({ tone: 'warning', title: t('dicom.confirmRequired'), body: t('newCase.consentRequired') })
          setStep(3)
          return
        }
        if (choiceMissing) {
          setSubmitting(false)
          pushToast({ tone: 'warning', title: t(choiceMissing), body: t('newCase.suggestionUnclearHint') })
          return
        }
        // Without a preview the vet has not seen the modality / region the analysis will use, and
        // a study the DICOM does not place would be refused only after the upload. Open the
        // suggestion now and let them confirm or choose; the next press sends.
        if (!dicomPreview) {
          setSubmitting(false)
          await previewDicomMetadata(pendingDemoKind ?? undefined)
          return
        }
      }
      const picked = files.filter((f): f is UploadFile & { file: File } => Boolean(f.file))
      const blobs = picked.map((f) => f.file)
      const withDocuments = pipeline === 'document_context' && blobs.length > 0
      // With documents the patient is made once the upload is accepted (a blocked one leaves none).
      let patientId = withDocuments ? null : await ensurePatientId()
      let result
      if (pipeline === 'dicom_metadata') {
        // Hand off to the background analysis task (#98): upload → confirm → enqueue keep
        // running when the vet leaves the page; progress shows in the top bar.
        const pendingId = `pending-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
        const instanceCount =
          (instanceCountOf(dicomPreview) ?? dicomFiles.length) || 1
        setAnalyzeHandoff({
          patient: { ...patient },
          clinical: { ...clinical },
          neuro: { ...neuro },
          priority,
          clinicalHistoryStructured: buildStructuredHistory(patient, clinical, neuro, questions, t),
          pendingId,
          files: dicomFiles.slice(),
          pendingDemo: pendingDemoKind,
          ingestId: dicomPreview && !dicomPreview.blocked ? dicomPreview.ingest_id : undefined,
          uploadSnap: dicomPreview && !dicomPreview.blocked ? dicomPreview : null,
          patientName: patient.name,
          species: patient.species,
          breed: patient.breed,
          ageYears: Number.isFinite(patient.age) ? String(patient.age) : '',
          history,
          consent: imagingConsent,
          // Without a preview the choice on screen belongs to earlier images: use the new suggestion.
          acceptSuggestion: !dicomPreview || acceptSuggestion,
          overrideModality: overrideModality || 'OTHER',
          overrideRegion: overrideRegion || 'UNKNOWN',
          vetName,
          ownerName: patient.ownerName.trim(),
          patientId,
        })
        addCase(
          buildPendingDicomCase({ pendingId, patient, clinical, neuro, priority, stamp, instanceCount, demoKind: pendingDemoKind, built, vetName }),
        )
        setSubmitting(false)
        nav(`/vakalar/${pendingId}/isleme`, { replace: true })
        return
      }
      if (withDocuments) {
        const upload = await uploadDocuments({
          files: blobs,
          documentTypes: picked.map((f) => DOC_TYPE_CODE[f.type] ?? ''),
          modalityHint: documentModality,
          anatomicalRegionHint: documentRegion,
          patientName: patient.name,
          species: patient.species,
          breed: patient.breed,
          clinicalHistory: history,
          signal: controller.signal,
        })
        if (upload.blocked) {
          setSubmitting(false)
          pushToast({ tone: 'error', title: t('newCase.toastDocBlocked'), body: upload.block_reason ?? t('newCase.toastUploadError') })
          return
        }
        patientId = await ensurePatientId()
        if (upload.rejected_files?.length) {
          pushToast({ tone: 'info', title: t('cases.detail.toastDocRejected'), body: upload.rejected_files.join(', ') })
        }
        result = await confirmDocumentAndAnalyze(upload.ingest_id, {
          signal: controller.signal,
          cancelBackendOnAbort: true,
          ownerName,
          patientId,
          patientAgeYears: patient.age || undefined,
          priority: triage,
          clinicalHistoryStructured: buildStructuredHistory(patient, clinical, neuro, questions, t),
        })
      } else {
        // "Belge" without a file: the typed history stays the case's history and no document is
        // made up from it, so the case counts 0 documents (#303).
        const noDocument = pipeline === 'document_context'
        result = await createAndAnalyzeCase({
          patientId,
          patientName: patient.name,
          species: patient.species,
          breed: patient.breed,
          clinicalHistory: history,
          scenario: pipeline,
          ...(noDocument ? { modality: documentModality, anatomicalRegion: documentRegion } : {}),
          patientAgeYears: patient.age || undefined,
          ownerName,
          priority: triage,
          clinicalHistoryStructured: buildStructuredHistory(patient, clinical, neuro, questions, t),
          signal: controller.signal,
          cancelBackendOnAbort: true,
        })
      }
      backendCaseId = result.job.case_id
      backendJobId = result.job.job_id
      backendOutcome = result.outcome
      backendFindings = result.findings ?? undefined
      backendDraft = result.report ?? undefined
      notAnalyzedReasons = result.job.not_analyzed_reasons
      if (result.report && result.findings) {
        const sections = draftToSections(result.report)
        built = {
          ...built,
          ai: pipelineToAssessment(result.findings, result.report),
          draft: sections,
        }
      } else if (result.outcome === 'failed') {
        built = failedAssessment(built, result.job.error_message, stamp, t)
      }
    } catch (err) {
      setSubmitting(false)
      if (submitAbortRef.current === controller) submitAbortRef.current = null
      if (err instanceof PollingCancelledError || (err instanceof DOMException && err.name === 'AbortError')) {
        pushToast({ tone: 'info', title: t('cases.detail.toastAnalysisStopped') })
        return
      }
      pushToast({ tone: 'error', title: t('apiErrors.unexpected'), body: toastErrorBody(err, t) })
      return
    }
    if (submitAbortRef.current === controller) submitAbortRef.current = null
    setSubmitting(false)

    const id = backendCaseId
    addCase(
      buildSubmittedCase({
        backendCaseId,
        backendJobId,
        backendOutcome,
        backendFindings,
        backendDraft,
        notAnalyzedReasons,
        patient,
        clinical,
        neuro,
        priority,
        intakeMode,
        dicomPreview,
        dicomFiles,
        files,
        built,
        stamp,
        t,
        vetName,
      }),
    )
    setTimeout(() => updateCase(id, { status: 'ai_analizi' }), AI_PHASE_START)
    setTimeout(() => {
      const done = nowStamp()
      const nextStatus = caseStatusFromBackendOutcome(backendOutcome)
      const { statusNote, milestone, tone, title } = completionMessages(backendOutcome, t, notAnalyzedReasons)
      updateCase(id, (c) => ({
        status: nextStatus,
        processingMs: PIPELINE_MS,
        statusNote: statusNote ?? c.statusNote,
        timeline: [
          ...c.timeline,
          { date: done, label: 'caseLog.analysisDone', by: 'Sistem' },
          { date: done, ...milestone, by: 'Sistem' },
        ],
      }))
      pushToast({ tone, title, body: t('newCase.toastCaseUpdated', { name: patient.name }) })
    }, PIPELINE_MS)
    nav(`/vakalar/${id}/isleme`)
  }

  return (
    <>
      <PageHeader
        title={t('cases.newCaseTitle')}
        subtitle={t('cases.newCaseSubtitle')}
        crumbs={[{ label: t('nav.cases'), to: '/vakalar' }, { label: t('cases.newCaseTitle') }]}
        actions={
          <div className="flex flex-wrap gap-2">
            {DEMO_FIXTURES_ENABLED && (
              <Button variant="secondary" icon={<Sparkles className="h-4 w-4 text-teal-600" />} onClick={fillSample}>
                {t('cases.fillSampleShort')}
              </Button>
            )}
          </div>
        }
      />
      <AiQuotaNotice className="mb-5" />
      {DEMO_FIXTURES_ENABLED && (
        <DemoQuickFill onBrain={fillBrainBackend} onCervical={fillCervicalBackend} onDicomDemo={fillDicomDemo} />
      )}
      <Card className="mb-6 p-5">
        <StepIndicator steps={steps} current={step} onSelect={setStep} />
      </Card>

      <Card className="p-6">
        {patientLink.conflict && linkedPatient && (
          <PatientLinkNotice patient={patient} record={linkedPatient}
            saving={patientLink.saving} saveFailed={patientLink.saveFailed}
            onRestore={patientLink.restoreIdentity} onNewPatient={() => selectPatient(null)}
            onUpdate={() => void patientLink.updateIdentity()} />
        )}
        {step === 0 && (
          <fieldset disabled={patientLink.saving}>
            <PatientStep
              patient={patient}
              setField={P}
              linkedPatient={linkedPatient}
              onPickPatient={selectPatient}
              dicomFill={
                pacsIngestId
                  ? undefined
                  : {
                      fileCount: dicomFiles.length,
                      reading: viewer.headersLoading || pendingDicomChecks > 0,
                      filled: dicomFilled,
                      onAddFiles: (list) => {
                        setIntakeMode('dicom')
                        setPipeline(autoAnalysisChannel('dicom'))
                        void addDicomFiles(list)
                      },
                    }
              }
            />
          </fieldset>
        )}

        {step === 1 && (
          <ClinicalStep
            clinical={clinical}
            setField={C}
            radiologistQuestions={radiologistQuestions}
            setRadiologistQuestions={setRadiologistQuestions}
          />
        )}

        {step === 2 && <NeuroStep neuro={neuro} setNeuro={setNeuro} hint={hint} />}

        {step === 3 && (
          <UploadStep
            intakeMode={intakeMode}
            onSelectDocuments={() => {
              setIntakeMode('documents')
              setPipeline((p) => (DEMO_FIXTURES_ENABLED && p !== 'dicom_metadata' ? p : autoAnalysisChannel('documents')))
              setDicomPreview(null)
            }}
            onSelectDicom={() => {
              setIntakeMode('dicom')
              setPipeline(autoAnalysisChannel('dicom'))
            }}
            documents={
              <>
                <DocumentClassificationFields modality={documentModality} region={documentRegion} onModality={setDocumentModality} onRegion={setDocumentRegion} />
                <DocumentIntake files={files} setFiles={setFiles} onAddFiles={addFiles} />
              </>
            }
            dicom={
              <DicomIntake
                species={patient.species}
                dicomFiles={dicomFiles}
                dicomPreview={dicomPreview}
                viewer={viewer}
                submitting={submitting || pendingDicomChecks > 0}
                imagingConsent={imagingConsent}
                setImagingConsent={setImagingConsent}
                onAddFiles={addDicomFiles}
                uploadPct={previewUploadPct}
                selectionSummary={selectionSummary}
                patientCheck={patientCheck}
                patientName={patient.name}
                onEditPatient={() => setStep(0)}
                onRemoveFile={(file) => {
                  setDicomPreview(null)
                  resetSelectionChecks()
                  setDicomFiles((fs) => fs.filter((x) => x !== file))
                }}
                onClearAll={clearDicomFiles}
                onPreviewMetadata={(kind) => void previewDicomMetadata(kind)}
              />
            }
          />
        )}

        {step === 4 && (
          <SummaryStep
            patient={patient}
            clinical={clinical}
            radiologistQuestions={radiologistQuestions}
            neuro={neuro}
            hint={hint}
            intakeMode={intakeMode}
            setIntakeMode={setIntakeMode}
            files={files}
            dicomFiles={dicomFiles}
            dicomPreview={dicomPreview}
            pipeline={pipeline}
            setPipeline={setPipeline}
            classification={{ acceptSuggestion, setAcceptSuggestion, overrideModality, setOverrideModality, overrideRegion, setOverrideRegion }}
            submitting={submitting || pendingDicomChecks > 0 || viewer.headersLoading}
            patientStepReady={patientStepReady}
            consentMissing={pipeline === 'dicom_metadata' && !imagingConsent}
            goToStep={setStep}
            onPreviewMetadata={() => void previewDicomMetadata()}
            onSubmit={() => void submit()}
            onStop={() => submitAbortRef.current?.abort()}
            patientCheck={patientCheck}
            suggestedPriority={neuroPriority(neuro)}
            priorityChoice={priorityChoice}
            setPriorityChoice={setPriorityChoice}
          />
        )}

        {step < 4 && (
          <div className="mt-8 flex items-center justify-between border-t border-slate-100 pt-5">
            <Button variant="ghost" disabled={step === 0} onClick={() => setStep((s) => s - 1)} icon={<ArrowLeft className="h-4 w-4" />}>{t('common.back')}</Button>
            <div className="flex items-center gap-3">
              {!canNext && <span className="text-xs text-slate-500">{t('cases.fillRequired')}</span>}
              <Button disabled={!canNext || pendingDicomChecks > 0 || (step === 0 && viewer.headersLoading)} onClick={() => setStep((s) => s + 1)}>
                {t('common.next')} <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
        {step === 4 && (
          <div className="mt-6">
            <Button variant="ghost" onClick={() => setStep(3)} icon={<ArrowLeft className="h-4 w-4" />}>{t('common.back')}</Button>
          </div>
        )}
      </Card>
    </>
  )
}
