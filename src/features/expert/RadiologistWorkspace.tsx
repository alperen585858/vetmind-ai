import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { localizePath } from '../../i18n/paths'
import {
  AlertTriangle,
  FileDown,
  FileSearch,
  FileText,
  GraduationCap,
  ShieldCheck,
  History,
  Image as ImageIcon,
  Info,
  ListOrdered,
  Loader2,
  MessageCircleQuestion,
  Sparkles,
  Spline,
  Stethoscope,
  Layers,
} from 'lucide-react'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { isMissing, isOutage, toastErrorBody } from '../../shared/lib/apiErrors'
import { vhsSpeciesFrom, type VhsResult } from '../../shared/lib/vhs'
import type { DistanceCommit } from '../../shared/dicom/viewer/DistanceStatusBar'
import type { CordCommit } from '../../shared/dicom/viewer/CordStatusBar'
import { LEVEL_MAP_ID, ReportFiguresCard, isInPanels, withKeyImage, withSpecItems } from './workspace/ReportFiguresCard'
import { saveReportFigureSpecs } from '../../shared/api/reports'
import type { FigureItem } from '../../shared/types/report'
import { levelLabel, levelSpan, MYELOMALACIA_RATIO } from '../../shared/lib/cordLesion'
import { canonicalizeCaseId, isBackendCaseId } from '../../shared/lib/caseId'
import { AIFindingsPanel, type EvidenceFocus } from './AIFindingsPanel'
import { PdfPreviewPanel } from './workspace/PdfPreviewPanel'
import { SpineMapCard } from './workspace/SpineMapCard'
import { useAnnotateLabelOptions } from './workspace/useAnnotateLabelOptions'
import { Button } from '../../shared/ui/Button'
import { Card } from '../../shared/ui/Card'
import { GroundingWarnings, openSeriousWarnings } from '../../shared/ui/GroundingWarnings'
import { useWarningVerdict } from '../../shared/hooks/useWarningVerdict'
import { useMinorChecks } from '../../shared/hooks/useMinorChecks'
import { useCaseMarks } from '../../shared/hooks/useCaseMarks'
import { useLesionMasks } from '../../shared/hooks/useLesionMasks'
import { LesionList } from '../../shared/dicom/viewer/LesionList'
import { canPaint, largestSlice } from '../../shared/lib/lesionMask'
import { KeyImagesList } from '../../shared/dicom/viewer/KeyImagesList'
import { ViewerMarksList } from '../../shared/dicom/viewer/ViewerMarksList'
import { isKeyImage, keyMark, ownKeyImage } from '../../shared/lib/viewerMarks'
import { viewStore as viewStoreFor } from '../../shared/lib/viewerView'
import type { ViewerMark } from '../../shared/api/marks'
import type { LesionMask } from '../../shared/api/lesionMasks'
import { userErrorMessage } from '../../shared/lib/apiErrors'
import { EmptyState } from '../../shared/ui/EmptyState'
import { ModelAgreementLine } from './ModelAgreementLine'
import { ModelRunsPanel } from './ModelRunsPanel'
import { openConflictKeys } from './lib/modelRuns'
import { ProvenanceBanner, provenanceKindFromSource } from '../../shared/ui/ProvenanceBanner'
import { ReportDocumentEditor } from '../../shared/ui/ReportDocumentEditor'
import {
  hideBackendCase,
  fetchCaseModelRuns,
  draftToSections,
  initManualReport,
  saveBackendDraftReport,
  reviewCaseEvidence,
  type FinalLookNote,
} from '../../shared/api'
import { type DicomFramePreview } from '../../shared/lib/dicomPreview'
import { cleanClinicalHistory, displayClinic, modalityLabel, regionLabel } from '../../shared/lib/displayClean'
import {
  collectOverlayInputsFromFindings,
  eligibleOverlaysForFrame,
} from '../../shared/lib/overlayEligibility'
import type { BackendCaseSummary, ReportSections, VetCase } from '../../shared/types'
import { WorkspaceTopBar } from './workspace/WorkspaceTopBar'
import { WorkspaceSection, useWorkspaceSections, type SectionId } from './workspace/WorkspaceSection'
import { buildSpineMap } from '../../shared/lib/spineMap'
import { WorkspaceViewer } from './workspace/WorkspaceViewer'
import { ReadingRoom, useMediaQuery } from './workspace/ReadingRoom'
import { LiveReportEditor, type ReportHighlight } from './workspace/LiveReportEditor'
import { useNewDesign } from '../../shared/design/useDesign'
import { ReportSourcesBox } from './workspace/ReportSourcesBox'
import { isAiDraft } from './workspace/reportSources'
import { locateQuote, proposeFix, warningSection } from '../../shared/lib/warningFix'
import { buildSliceMarks } from '../../shared/lib/sliceMarks'
import { checkSummary, findingForAlias } from '../../shared/lib/reportCitations'
import { TechToolsPanel } from './workspace/TechToolsPanel'
import { DecisionModal, DeleteCaseModal, type ReviewModal } from './workspace/ReviewModals'
import { FinalLook, noteKey } from './workspace/FinalLook'
import { recheckInText } from '../../shared/lib/recheckInText'
import { ApprovedNextModal } from './workspace/ApprovedNextModal'
import { afterApproval, worklistNeighbours } from './workspace/nextCase'
import { createReviewActions } from './workspace/reviewActions'
import { EMPTY_APPROVAL_CARE, type ApprovalCare } from './workspace/ApprovalCare'
import { TemplateMenu } from './workspace/ReportTemplates'
import { appendPhrase, PhraseMenu, useReportPhrases } from './workspace/ReportPhrases'
import { getSectionLabels } from '../../shared/demo/clinic'
import { countReportableEvidence, useCaseFrames, listAssignedWaiting, useReportVersions, useWorklist } from './workspace/useWorkspaceData'
import { approvalChecks, canAutosave, sameReportText } from './workspace/approvalChecks'
import { draftSaved, draftSent, dropDraft, syncKeptDraft, takeKeptDraft } from './workspace/keptDrafts'
import { useDraftAutosave } from './workspace/useDraftAutosave'
import { usePageParts } from '../../shared/shell/PageParts'

const figureItemOf = (m: ViewerMark): FigureItem => ({ sop_instance_uid: m.sop_instance_uid, frame_index: m.frame_index })

export default function RadiologistWorkspace() {
  const { ComparisonSection, PriorStudiesPanel } = usePageParts()
  const { id: routeId = '' } = useParams()
  const id = canonicalizeCaseId(routeId)
  const nav = useLocalizedNavigate()
  const newDesign = useNewDesign()
  const { getCase, hydrateBackendCase, pushToast, updateCase, removeCase, role, session } = useApp()
  const { t, locale } = useLocale()
  // Whose unsaved text is kept: read when a case loads and when a save ends.
  const readerRef = useRef(session?.email)
  if (session?.email) readerRef.current = session.email
  const c = getCase(id) ?? (routeId ? getCase(routeId) : undefined)
  const [hydrating, setHydrating] = useState(() => Boolean(isBackendCaseId(id) && !c))
  const [text, setText] = useState<ReportSections | undefined>(c?.report ?? c?.aiDraft)
  // Which case the editor text belongs to and what the server last stored: autosave and the
  // unsaved-text guard compare against it, and never write one case's text into another.
  const [textOwner, setTextOwner] = useState<DraftOwner | null>(() => draftOwnerOf(c))
  const [savedText, setSavedText] = useState<ReportSections | undefined>(c?.report)
  const [savedAt, setSavedAt] = useState<Date | null>(null)
  const [autosaveFailed, setAutosaveFailed] = useState(false)
  const [autosaveRetry, setAutosaveRetry] = useState(false)
  // Why the case could not be loaded, unless the server says there is no such case.
  const [loadError, setLoadError] = useState<unknown>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const loadedRef = useRef(false)
  const [imagesShown, setImagesShown] = useState(0)
  const shownFramesRef = useRef(new Set<string>())
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  // The case and text sent with a reject: that text is never autosaved afterwards.
  const rejectedRef = useRef<{ rowId: string; sections: ReportSections } | null>(null)
  const [saving, setSaving] = useState(false)
  const [modal, setModal] = useState<ReviewModal>(null)
  const [approvedNext, setApprovedNext] = useState<ReturnType<typeof afterApproval> | null>(null)
  const { frames, loadingFrames, error, setError, totalFiles, loadedFiles, hasMore, loadMore } = useCaseFrames(c)
  const caseMarks = useCaseMarks(c?.backendCaseId)
  const lesions = useLesionMasks(c?.backendCaseId, session?.email, {
    enabled: canPaint(c?.modality),
    locked: Boolean(c?.backendDraft?.immutable) || c?.status === 'onaylandi',
  })
  const viewStore = useMemo(() => viewStoreFor(session?.email, c?.backendCaseId), [session?.email, c?.backendCaseId])
  const { versions, refresh: refreshVersions } = useReportVersions(c)
  const worklist = useWorklist(id)
  const [deleting, setDeleting] = useState(false)
  const [reason, setReason] = useState('')
  const [reasonCodes, setReasonCodes] = useState<string[]>([])
  const [rememberLesson, setRememberLesson] = useState(true)
  const [approvalCare, setApprovalCare] = useState<ApprovalCare>(EMPTY_APPROVAL_CARE)
  // Approve dialog: final-look notes on the text (null while loading) and what the specialist ticked.
  const [finalNotes, setFinalNotes] = useState<FinalLookNote[] | null>(null)
  const [ackedNotes, setAckedNotes] = useState<Set<string>>(() => new Set())
  const [ackedSerious, setAckedSerious] = useState(false)
  // Conflicts between models nobody decided (analysis behind the draft); the server checks them again.
  const [openConflicts, setOpenConflicts] = useState<string[]>([])
  const [ackedConflicts, setAckedConflicts] = useState(false)
  // Every opening of the approve dialog asks again: ticks never carry over to another look.
  useEffect(() => {
    if (modal !== 'approve') return
    setAckedNotes(new Set())
    setAckedSerious(false)
    setAckedConflicts(false)
    setOpenConflicts([])
    const id = c?.backendCaseId
    if (!id) return
    const ac = new AbortController()
    // A failed load hides the box; the server still refuses with model_conflicts_unresolved.
    fetchCaseModelRuns(id, ac.signal)
      .then((list) => !ac.signal.aborted && setOpenConflicts(openConflictKeys(list)))
      .catch(() => undefined)
    return () => ac.abort()
  }, [modal, c?.backendCaseId])
  const [regenerating, setRegenerating] = useState(false)
  const [resendingAi, setResendingAi] = useState(false)
  const [evidenceFocus, setEvidenceFocus] = useState<EvidenceFocus | null>(null)
  const [focusRequestId, setFocusRequestId] = useState(0)
  // Single column of collapsible sections; which ones are open is remembered between cases.
  const { open: sectionOpen, setOpen: setSectionOpen } = useWorkspaceSections({
    clinical: false,
    images: true,
    spine: true,
    findings: false,
    models: false,
    report: true,
    pdf: false,
    figures: false,
    history: false,
  })
  const [overlaysVisible, setOverlaysVisible] = useState(true)
  const [activeViewerFrame, setActiveViewerFrame] = useState<DicomFramePreview | null>(null)
  const cropGetterRef = useRef<(() => FigureItem | null) | null>(null)
  const resendAbortRef = useRef<AbortController | null>(null)
  const annotateLabelOptions = useAnnotateLabelOptions(c, locale)
  // Wide screens get the reading room (image beside the report); narrow ones keep one column.
  const wide = useMediaQuery('(min-width: 1280px)')
  // The wide reading room loads its own phrases inside LiveReportEditor.
  const phrases = useReportPhrases(!wide)
  const sectionLabels = getSectionLabels(t)
  const [roomTab, setRoomTab] = useState('report')
  const onWarningVerdict = useWarningVerdict(c)
  const minorChecks = useMinorChecks()
  const [highlight, setHighlight] = useState<ReportHighlight | null>(null)
  useEffect(() => {
    if (!highlight) return
    const id = window.setTimeout(() => setHighlight(null), 6000)
    return () => window.clearTimeout(id)
  }, [highlight])
  const sliceMarks = useMemo(() => buildSliceMarks(c?.backendFindings), [c?.backendFindings])

  const viewerOverlays = useMemo(() => {
    const findings = c?.backendFindings?.findings
    if (!findings?.length) return []
    const inputs = collectOverlayInputsFromFindings(findings)
    return eligibleOverlaysForFrame(inputs, {
      activeSopUid: activeViewerFrame?.sopInstanceUid || evidenceFocus?.sop || null,
      // Frame shown in the viewer; single-frame files are frame 0.
      activeFrameIndex: activeViewerFrame ? (activeViewerFrame.frameIndex ?? 0) : (evidenceFocus?.frameIndex ?? 0),
      selectedEvidenceId: evidenceFocus?.evidenceId ?? null,
      overlaysVisible,
    })
  }, [c?.backendFindings?.findings, activeViewerFrame, evidenceFocus, overlaysVisible])

  useEffect(() => {
    // Drop previous case's editor text immediately so Approve can't hit a case with no draft.
    setText(undefined)
    setTextOwner(null)
    setSavedAt(null)
    setAutosaveFailed(false)
    setAutosaveRetry(false)
    setLoadError(null)
    loadedRef.current = false
    shownFramesRef.current = new Set()
    setImagesShown(0)
    if (!isBackendCaseId(id)) {
      setHydrating(false)
      return
    }
    let cancelled = false
    setHydrating(true)
    const onError = (err: unknown) => {
      if (!cancelled) setLoadError(isMissing(err) ? null : err)
    }
    void hydrateBackendCase(id, onError).then((mapped) => {
      if (cancelled) return
      loadedRef.current = true
      const owner = draftOwnerOf(mapped)
      const sections = mapped?.report ?? mapped?.aiDraft
      // Text whose save failed when this case was left (see keptDrafts).
      const kept = owner
        ? takeKeptDraft(readerRef.current, owner.key, {
            report: mapped?.report,
            writable: canAutosave({
              caseKey: owner.key,
              status: mapped?.status,
              immutable: Boolean(mapped?.backendDraft?.immutable),
              sections,
            }),
          })
        : null
      setText(kept?.state === 'restore' ? kept.sections : sections)
      setTextOwner(owner)
      setSavedText(mapped?.report)
      if (kept?.state === 'restore') pushToast({ tone: 'info', title: t('review.workspace.keptRestored') })
      if (kept?.state === 'outdated') {
        pushToast({
          tone: 'error',
          title: t('review.workspace.keptOutdated'),
          body: t('review.workspace.keptOutdatedBody'),
        })
      }
      setHydrating(false)
    })
    return () => {
      cancelled = true
    }
    // Only the case, or "try again", loads it anew: a language change must not reset the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, hydrateBackendCase, loadAttempt])

  const heroFacts = useMemo(() => {
    if (!c) return []
    const dash = t('common.dash')
    const breed = c.patient.breed && !['—', '-'].includes(c.patient.breed.trim()) ? c.patient.breed : ''
    return [
      { label: t('review.colSpeciesBreed'), value: [c.patient.species, breed].filter(Boolean).join(' · ') || dash },
      { label: t('review.workspace.factAge'), value: c.patient.age ? t('review.workspace.ageYears', { age: c.patient.age }) : dash },
      { label: t('review.workspace.factClinic'), value: displayClinic(c.clinic) || dash },
      {
        label: t('review.workspace.factStudy'),
        value: [modalityLabel(t, c.modality), regionLabel(t, c.anatomicalRegion)].filter(Boolean).join(' · ') || dash,
      },
    ]
  }, [c, t])

  const subline = c
    ? [
        c.patient.species,
        c.patient.breed && !['—', '-'].includes(c.patient.breed.trim()) ? c.patient.breed : '',
        c.patient.age ? t('review.workspace.ageYears', { age: c.patient.age }) : '',
        displayClinic(c.clinic),
      ]
        .filter(Boolean)
        .join(' · ')
    : ''

  const provSource = c?.backendFindings?.source_kind || c?.backendDraft?.generation?.source_kind
  const provKind = provenanceKindFromSource(provSource, { analysisMode: (provSource || '').toString().toLowerCase() })
  const provModel = c?.backendFindings?.source_model_id || c?.backendDraft?.generation?.model_id || undefined

  const clinicalText = c ? cleanClinicalHistory(c.clinical.history) || c.clinical.complaint || '' : ''

  const worklistNav = useMemo(() => worklistNeighbours(worklist, c?.backendCaseId || c?.id || id), [worklist, c?.backendCaseId, c?.id, id])

  const reportableEvidenceCount = useMemo(() => countReportableEvidence(c), [c])

  // Ctrl/Cmd+S saves the draft. These hooks must run before the early returns below
  // (loading / not found / no draft), or React sees a different hook count between
  // renders and the page crashes when the case finishes loading.
  const onSaveDraftRef = useRef<(opts?: { silent?: boolean }) => Promise<boolean | void>>(async () => undefined)
  const onApproveKeyRef = useRef<() => void>(() => undefined)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void onSaveDraftRef.current()
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault()
        onApproveKeyRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Judged on the case the text belongs to, so a case switch still flushes the previous text.
  const ownerCase = textOwner ? getCase(textOwner.rowId) : undefined
  // Approved, rejected or cancelled cases take no more draft writes (a reject must not be followed by a save).
  const draftDirty =
    Boolean(textOwner) &&
    canAutosave({
      caseKey: textOwner?.key ?? '',
      status: ownerCase?.status,
      immutable: Boolean(ownerCase?.backendDraft?.immutable),
      sections: text,
    }) &&
    !sameReportText(text, savedText)

  /**
   * Stores `sections` as the draft of `target`. Saves run one after another, so a manual
   * save never races an automatic one. Never touches the frozen AI text (`aiDraft`).
   */
  function persistDraft(target: DraftOwner, sections: ReportSections, opts: { silent?: boolean; auto?: boolean } = {}) {
    const reader = readerRef.current
    const run = async () => {
      if (opts.auto) {
        const rejected = rejectedRef.current?.rowId === target.rowId ? rejectedRef.current.sections : null
        const live = getCaseRef.current(target.rowId)
        const state = {
          caseKey: target.key,
          status: live?.status,
          immutable: Boolean(live?.backendDraft?.immutable),
          sections,
        }
        if (!canAutosave({ ...state, rejectedWith: rejected })) {
          // The report is closed: nothing left to save. Not when the case is unknown (signed out)
          // or the reject with this text has not gone through: then the text is still unsaved.
          if (live && !canAutosave(state)) dropDraft(reader, target.key)
          return false
        }
      }
      setSaving(true)
      draftSent(reader, target.key, sections)
      try {
        const draft = await saveBackendDraftReport(target.key, sections)
        updateCase(target.rowId, { report: sections, backendDraft: draft })
        setSavedText((prev) => (textOwnerRef.current?.rowId === target.rowId ? sections : prev))
        setSavedAt(new Date())
        setAutosaveFailed(false)
        setAutosaveRetry(false)
        draftSaved(reader, target.key, sections)
        if (!opts.silent) pushToast({ tone: 'success', title: t('review.workspace.toastDraftSaved') })
        return true
      } catch (err) {
        // A failed automatic save shows beside the save button instead of a toast on every pause.
        if (opts.auto) {
          if (mountedRef.current && textOwnerRef.current?.rowId === target.rowId) {
            setAutosaveFailed(true)
            setAutosaveRetry(isOutage(err))
          } else {
            pushToast({
              tone: 'error',
              title: t('review.workspace.keptOnLeave'),
              body: t('review.workspace.keptOnLeaveBody'),
            })
          }
        } else
          pushToast({
            tone: 'error',
            title: t('review.workspace.toastDraftSaveFailed'),
            body: toastErrorBody(err, t),
          })
        return false
      } finally {
        setSaving(false)
      }
    }
    const next = saveQueueRef.current.then(run, run)
    saveQueueRef.current = next
    return next
  }
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const ownerKnown = Boolean(ownerCase)
  useEffect(() => {
    // Before the load ends this is the copy from the list, and the kept text is still waiting.
    if (!loadedRef.current || !textOwner) return
    syncKeptDraft(readerRef.current, textOwner.key, { text, saved: savedText, dirty: draftDirty, caseKnown: ownerKnown })
  }, [textOwner, text, savedText, draftDirty, ownerKnown])
  const textOwnerRef = useRef(textOwner)
  textOwnerRef.current = textOwner
  // The store as of the latest render: an automatic save re-checks the case right before it runs.
  const getCaseRef = useRef(getCase)
  getCaseRef.current = getCase

  useDraftAutosave({
    identity: textOwner?.rowId ?? '',
    dirty: draftDirty,
    editKey: text,
    retry: autosaveRetry,
    save: () => (textOwner && text ? persistDraft(textOwner, text, { silent: true, auto: true }) : Promise.resolve(false)),
  })

  if (hydrating) {
    return (
      <Card>
        <EmptyState icon={<Loader2 className="h-6 w-6 animate-spin" />} title={t('review.workspace.loading')} />
      </Card>
    )
  }
  if (loadError) {
    return (
      <Card>
        <EmptyState
          icon={<FileSearch className="h-6 w-6" />}
          title={t('review.workspace.loadFailed')}
          text={toastErrorBody(loadError, t)}
          action={
            <button type="button" className="text-sm font-medium text-teal-700" onClick={() => setLoadAttempt((n) => n + 1)}>
              {t('common.retry')}
            </button>
          }
        />
      </Card>
    )
  }
  if (!c) {
    return (
      <Card>
        <EmptyState
          icon={<FileSearch className="h-6 w-6" />}
          title={t('review.workspace.notFound')}
          action={<LocalizedLink to="/kuyruk" className="text-sm font-medium text-teal-700">{t('review.workspace.backToQueue')}</LocalizedLink>}
        />
      </Card>
    )
  }
  // Backend "analyzing" maps to ai_analizi; isleniyor = documents still being processed.
  const isAnalyzing = c.status === 'ai_analizi' || c.status === 'isleniyor'
  const needsManualInit =
    !text &&
    (c.status === 'manuel_inceleme' ||
      c.status === 'analiz_basarisiz' ||
      c.backendOutcome === 'unsupported' ||
      c.backendOutcome === 'failed' ||
      (!c.backendDraft && !isAnalyzing))

  if (!text) {
    return (
      <Card>
        <EmptyState
          icon={<AlertTriangle className="h-6 w-6" />}
          title={t('review.workspace.noDraftTitle')}
          text={
            isAnalyzing
              ? t('review.workspace.noDraftAnalyzing')
              : needsManualInit
                ? t('review.workspace.noDraftManual')
                : t('review.workspace.noDraftDefault')
          }
          action={
            needsManualInit && (c.backendCaseId || c.id).startsWith('case-') ? (
              <Button
                disabled={saving}
                onClick={() => {
                  const caseKey = c.backendCaseId || c.id
                  setSaving(true)
                  void initManualReport(caseKey)
                    .then(async (draft) => {
                      const sections = draftToSections(draft)
                      setText(sections)
                      setTextOwner({ key: caseKey, rowId: c.id })
                      setSavedText(sections)
                      updateCase(c.id, {
                        report: sections,
                        aiDraft: sections,
                        backendDraft: draft,
                        status: 'uzman_incelemesinde',
                      })
                      await hydrateBackendCase(caseKey)
                      pushToast({ tone: 'success', title: t('review.workspace.manualDraftStarted') })
                    })
                    .catch((err) =>
                      pushToast({
                        tone: 'error',
                        title: t('review.workspace.manualDraftFailed'),
                        body: toastErrorBody(err, t),
                      }),
                    )
                    .finally(() => setSaving(false))
                }}
              >
                {saving ? t('review.workspace.manualDraftStarting') : t('review.workspace.manualDraftStart')}
              </Button>
            ) : (
              <LocalizedLink to={`/vakalar/${c.id}`} className="text-sm font-medium text-teal-700">
                {t('review.workspace.caseDetailLink')}
              </LocalizedLink>
            )
          }
        />
      </Card>
    )
  }

  const caseRow = c
  const caseKey = canonicalizeCaseId(caseRow.backendCaseId || caseRow.id)
  const immutable = Boolean(caseRow.backendDraft?.immutable) || caseRow.status === 'onaylandi'
  const aiDraftStrip = newDesign && !immutable && isAiDraft(caseRow.backendDraft) ? (
    <p className="vm-ai-strip">{t('readingRoom.aiDraftStrip')}</p>
  ) : null

  /** Hard navigate so approve never leaves the user on the worklist/workspace. */
  function goToApprovedReport(id: string) {
    const target = localizePath(`/raporlar/${canonicalizeCaseId(id)}`, locale)
    window.location.assign(target)
  }
  /** Offer the next waiting case; with none, or when the list cannot be read, open the report as before. */
  async function afterApprove(id: string) {
    const offer = await listAssignedWaiting()
      .then((rows) => afterApproval(rows, id))
      .catch(() => null)
    if (offer?.next) setApprovedNext(offer)
    else goToApprovedReport(id)
  }
  const validationFailed =
    caseRow.backendDraft?.status === 'validation_failed' ||
    String(caseRow.backendDraft?.status || '').toLowerCase() === 'validation_failed'
  const approveBlocked = immutable || validationFailed

  /** Warning → its sentence in the report: switch to the report and mark it in yellow. */
  const showSentence = (at: { key: ReportHighlight['key']; start: number; end: number }) => {
    setRoomTab('report')
    setHighlight({ ...at, nonce: Date.now() })
  }
  const jumpToSentence = (quote: string, raw?: string) => {
    // Prefer the section the warning names; fall back to any section if it moved.
    const key = raw ? warningSection(raw) : null
    const at = text ? (key && locateQuote(text, quote, { key })) || locateQuote(text, quote) : null
    if (at) showSentence(at)
    else pushToast({ tone: 'info', title: t('kb.groundingSentenceGone') })
  }
  const canFixWarning = (raw: string) => !immutable && proposeFix(raw, text) !== null
  /** One-click fix for a side / level / sex mix-up: edits the editor text; the radiologist still saves. */
  const fixWarning = (raw: string) => {
    const fix = proposeFix(raw, text)
    if (!fix) return
    setText(fix.next)
    pushToast({ tone: 'success', title: t('kb.groundingFixed'), body: t('kb.groundingFixedBody') })
    showSentence(fix)
  }

  async function onSaveDraft(opts?: { silent?: boolean }) {
    if (!text || immutable) return false
    return persistDraft({ key: caseKey, rowId: caseRow.id }, text, opts)
  }

  onSaveDraftRef.current = onSaveDraft
  onApproveKeyRef.current = () => {
    if (!approveBlocked && !modal) setModal('approve')
  }

  async function goAssigned(target: BackendCaseSummary | null) {
    if (!target) return
    // A failed save keeps the radiologist on this case with their text (the error toast says why).
    if (!immutable && text && !(await onSaveDraft({ silent: true }))) return
    nav(`/vakalar/${target.case_id}/calisma`)
  }

  /** VHS measurement → one line at the end of the Findings section (radiologist edits/saves). */
  function appendVhsToReport(r: VhsResult) {
    const line = t('vhs.reportLine', {
      vhs: r.vhs.toFixed(1),
      category: t(`vhs.category.${r.category}`),
      reference: r.reference ? t('vhs.reportReference', { min: r.reference.min, max: r.reference.max }) : '',
      long: r.longV.toFixed(1),
      short: r.shortV.toFixed(1),
    })
    setText((prev) => {
      if (!prev) return prev
      const current = prev.bulgular.trimEnd()
      return { ...prev, bulgular: current ? `${current}\n${line}` : line }
    })
    pushToast({ tone: 'success', title: t('vhs.added'), body: t('vhs.addedBody') })
  }

  /** Cord lesion measurement → findings line (+ myelomalacia caution) for the radiologist to edit. */
  function appendCordToReport(r: CordCommit & { series?: string; slice?: number }) {
    const unit = r.calibrated ? 'mm' : 'px'
    const levels = levelLabel(r.cranialLevel, r.caudalLevel)
    const span = levelSpan(r.cranialLevel, r.caudalLevel)
    const where = [r.series, r.slice != null ? t('cord.reportSlice', { n: r.slice }) : ''].filter(Boolean).join(', ')
    const lines = [
      t('cord.reportLine', {
        levels: levels ? t('cord.reportLevels', { levels, span: span ?? '?' }) : '',
        length: r.lesionLength.toFixed(1),
        unit,
        ratio: r.ratio.toFixed(1),
        where: where ? ` (${where})` : '',
      }).replace(/\s+/g, ' ').trim(),
    ]
    if (r.myelomalaciaRisk) lines.push(t('cord.reportRisk', { ratio: r.ratio.toFixed(1), limit: MYELOMALACIA_RATIO }))
    setText((prev) => {
      if (!prev) return prev
      const current = prev.bulgular.trimEnd()
      return { ...prev, bulgular: [current, ...lines].filter(Boolean).join('\n') }
    })
    pushToast({ tone: 'success', title: t('vhs.added'), body: t('cord.addedBody') })
  }

  /** Distance measurement → one line at the end of the Findings section, in the radiologist's words. */
  function appendDistanceToReport(d: DistanceCommit) {
    const where = [d.series, d.slice != null ? t('cord.reportSlice', { n: d.slice }) : ''].filter(Boolean).join(', ')
    const line = t('distance.reportLine', {
      what: d.what || t('distance.default'),
      mm: d.mm.toFixed(1),
      where: where ? ` (${where})` : '',
    })
    setText((prev) => (prev ? { ...prev, bulgular: [prev.bulgular.trimEnd(), line].filter(Boolean).join('\n') } : prev))
    pushToast({ tone: 'success', title: t('distance.added'), body: t('cord.addedBody') })
  }

  const spineMr = caseRow.modality === 'MR' && (caseRow.anatomicalRegion === 'THORACOLUMBAR' || caseRow.anatomicalRegion === 'CERVICAL')
  const figureSpecs = caseRow.backendDraft?.figure_specs ?? []
  const spineTexts = [text?.bulgular ?? '', text?.degerlendirme ?? '']
  // Approved reports have their real PDF; the live preview is for drafts being edited.
  const pdfPreviewable = Boolean(c.backendCaseId && caseRow.backendDraft && !immutable)

  /** Level map slice from the viewer → level-map figure (at most two slices side by side). */
  async function addLevelMapSlice(item: FigureItem) {
    const backendId = caseRow.backendCaseId
    if (!backendId) return
    const current = figureSpecs.find((s) => s.figure_id === LEVEL_MAP_ID)?.items ?? []
    const items = [...current, item].slice(-2)
    try {
      const draft = await saveReportFigureSpecs(backendId, withSpecItems(figureSpecs, LEVEL_MAP_ID, 'level_map', items))
      updateCase(caseRow.id, { backendDraft: draft })
      pushToast({ tone: 'success', title: t('figures.added'), body: t('figures.addedBody') })
    } catch (e) {
      pushToast({ tone: 'error', title: t('figures.saveFailed'), body: e instanceof Error ? e.message : String(e) })
    }
  }

  /** #411: a key image becomes a slice of a report panel, drawn from the images at approval. */
  async function addKeyImage(image: ViewerMark) {
    const backendId = caseRow.backendCaseId
    if (!backendId) return
    const next = withKeyImage(figureSpecs, figureItemOf(image))
    if (!next) {
      pushToast({ tone: 'warning', title: t('keyImages.panelsFull') })
      return
    }
    try {
      updateCase(caseRow.id, { backendDraft: await saveReportFigureSpecs(backendId, next) })
      pushToast({ tone: 'success', title: t('figures.added'), body: t('keyImages.addedBody') })
    } catch (e) {
      pushToast({ tone: 'error', title: t('figures.saveFailed'), body: userErrorMessage(e, t) })
    }
  }

  const { decide, resendFullPipelineToAI, regenerateWithAI, onAnnotateCommit } = createReviewActions({
    caseRow,
    caseKey,
    immutable,
    text,
    // Text from the server (after approve, revision or a new AI draft) is saved by definition.
    setText: (next) => {
      setText(next)
      if (typeof next !== 'function') setSavedText(next)
    },
    reason,
    reasonCodes,
    rememberLesson,
    approvalCare,
    resetApprovalCare: () => setApprovalCare(EMPTY_APPROVAL_CARE),
    approvalAcks: {
      notes: (finalNotes ?? []).filter((n) => ackedNotes.has(noteKey(n))),
      warnings: ackedSerious
        ? openSeriousWarnings(c.backendDraft?.validation_warnings, c.backendDraft?.warning_verdicts, minorChecks)
        : [],
      modelConflicts: ackedConflicts ? openConflicts : [],
    },
    setReason,
    setReasonCodes,
    setModal,
    setError,
    setResendingAi,
    setRegenerating,
    resendAbortRef,
    evidenceFocus,
    setEvidenceFocus,
    activeViewerFrame,
    onSaveDraft,
    refreshVersions,
    goToApprovedReport,
    afterApprove,
    hydrateBackendCase,
    updateCase,
    pushToast,
    nav,
    t,
  })

  function deleteCase() {
    if (!caseRow || deleting || !caseKey.startsWith('case-')) return
    setDeleting(true)
    void hideBackendCase(caseKey)
      .then(() => {
        dropDraft(readerRef.current, caseKey)
        removeCase(caseRow.id)
        pushToast({ tone: 'success', title: t('review.workspace.toastDeleted'), body: caseRow.patient.name })
        nav('/kuyruk')
      })
      .catch((err) =>
        pushToast({
          tone: 'error',
          title: t('review.workspace.toastDeleteFailed'),
          body: toastErrorBody(err, t),
        }),
      )
      .finally(() => setDeleting(false))
  }

  const findingsCount = c.backendFindings?.findings?.length ?? 0
  const pendingMarks = (c.backendFindings?.findings ?? [])
    .flatMap((f) => f.evidence_references ?? [])
    .filter(
      (e) =>
        (e.origin || 'ai_proposed') === 'ai_proposed' &&
        !['accepted', 'edited', 'rejected'].includes(e.review_status || 'pending'),
    ).length
  const spineMarked = spineMr
    ? buildSpineMap({ figureSpecs, texts: spineTexts, region: caseRow.anatomicalRegion }).segments.filter(
        (s) => s.kind === 'body' && s.state !== 'none',
      ).length
    : 0
  const levelMapSlices = figureSpecs.find((s) => s.figure_id === LEVEL_MAP_ID)?.items.length ?? 0
  const impressionLine = (text.degerlendirme || '').replace(/\s+/g, ' ').trim()
  const checkCounts = checkSummary(text, c.backendDraft?.verification?.verdicts)
  const openSerious = openSeriousWarnings(c.backendDraft?.validation_warnings, c.backendDraft?.warning_verdicts, minorChecks).length
  // Level maps are for the spine; key images can put a panel into any report (#411).
  const showFigures = Boolean(c.backendCaseId) && ((spineMr && Boolean(caseRow.backendDraft)) || figureSpecs.length > 0)
  const isBackend = Boolean(c.backendCaseId || isBackendCaseId(c.id))
  const toggle = (sid: SectionId) => (v: boolean) => setSectionOpen(sid, v)

  function openSection(sid: SectionId) {
    if (wide) {
      setRoomTab(sid === 'findings' || sid === 'models' ? sid : 'report')
      return
    }
    setSectionOpen(sid, true)
    window.requestAnimationFrame(() =>
      document.getElementById(`section-${sid}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    )
  }

  function showInViewer(focus: EvidenceFocus) {
    setEvidenceFocus(focus)
    setFocusRequestId((n) => n + 1)
    if (wide) return
    setSectionOpen('images', true)
    window.requestAnimationFrame(() =>
      document.getElementById('section-images')?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    )
  }

  /** A report chip ("F2") was clicked: open the slice the AI marked for that finding. */
  function showFindingAlias(alias: string) {
    const finding = findingForAlias(alias, c?.backendFindings, c?.backendDraft?.citation_map)
    const ev = finding?.evidence_references?.find((e) => e.sop_instance_uid && e.review_status !== 'rejected')
    if (!ev) {
      pushToast({ tone: 'info', title: t('readingRoom.noSliceToast', { alias }) })
      return
    }
    if (!loadingFrames && !frames.some((f) => f.sopInstanceUid === ev.sop_instance_uid)) {
      pushToast({ tone: 'info', title: t('readingRoom.notLoadedToast', { alias }) })
      return
    }
    showInViewer({
      evidenceId: ev.evidence_id,
      sop: ev.sop_instance_uid,
      frameIndex: ev.frame_index,
      bbox: ev.bbox,
      overlayRef: ev.overlay_ref,
      origin: ev.origin || 'ai_proposed',
      reviewStatus: ev.review_status || 'pending',
      label: alias,
    })
  }

  const topBar = (
    <WorkspaceTopBar
      c={c}
      subline={subline}
      hasPrev={Boolean(worklistNav.prev)}
      hasNext={Boolean(worklistNav.next)}
      onPrev={() => void goAssigned(worklistNav.prev)}
      onNext={() => void goAssigned(worklistNav.next)}
      saving={saving}
      saveStatus={autosaveFailed && draftDirty ? 'failed' : draftDirty ? 'unsaved' : savedAt ? 'saved' : null}
      savedAt={savedAt}
      immutable={immutable}
      approveBlocked={approveBlocked}
      validationFailed={validationFailed}
      onSave={() => void onSaveDraft()}
      onApprove={() => setModal('approve')}
      onRevise={() => setModal('revizyon')}
      onReject={() => setModal('reddedildi')}
      room={wide}
    />
  )

  const todoLine = immutable ? null : (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-slate-600" aria-label={t('wsSections.todoTitle')}>
      <li className="mr-1 font-semibold text-navy-900">{t('wsSections.todoTitle')}</li>
      {pendingMarks ? (
        <li>
          <button type="button" onClick={() => openSection('findings')} className={TODO_STEP}>
            <span className={TODO_NUM}>1</span>
            {t('wsSections.todoMarks', { n: pendingMarks })}
          </button>
        </li>
      ) : null}
      <li>
        <button type="button" onClick={() => openSection('report')} className={TODO_STEP}>
          <span className={TODO_NUM}>{pendingMarks ? 2 : 1}</span>
          {t('wsSections.todoReport')}
        </button>
      </li>
    </ol>
  )

  const questionsBox = c.radiologistQuestions ? (
    <div className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
      <p className="flex items-center gap-1.5 text-xs font-semibold">
        <MessageCircleQuestion className="h-3.5 w-3.5" aria-hidden />
        {t('newCase.radiologistQuestions')}
      </p>
      <p className="mt-1 whitespace-pre-line">{c.radiologistQuestions}</p>
    </div>
  ) : null

  const clinicalBody = (
    <>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {heroFacts.map((f) => (
          <div key={f.label} className="rounded-xl bg-slate-50 px-3 py-2">
            <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{f.label}</dt>
            <dd className="mt-0.5 truncate text-sm font-semibold text-slate-800" title={f.value}>{f.value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-slate-700">
        {clinicalText || <span className="text-slate-400">{t('review.workspace.noClinicalHistory')}</span>}
      </p>
      {c.handoffNotes ? <p className="mt-2 text-xs text-teal-800">Handoff: {c.handoffNotes}</p> : null}
    </>
  )

  const shownSlice = activeViewerFrame?.sopInstanceUid
    ? { sopInstanceUid: activeViewerFrame.sopInstanceUid, frameIndex: activeViewerFrame.frameIndex ?? 0 }
    : null
  const currentKey = ownKeyImage(caseMarks.marks, shownSlice, session?.email)
  const toggleKeyImage = () => {
    if (currentKey) void caseMarks.remove(currentKey.mark_id)
    else if (shownSlice) void caseMarks.add(keyMark(shownSlice, activeViewerFrame?.seriesDescription, activeViewerFrame?.instanceNumber))
  }
  const showMark = (m: ViewerMark) =>
    showInViewer({ evidenceId: `mark-${m.mark_id}`, sop: m.sop_instance_uid, frameIndex: m.frame_index })

  const showLesion = (m: LesionMask) => {
    const slice = largestSlice(m)
    showInViewer({ evidenceId: `lesion-${m.mask_id}`, sop: slice.sop_instance_uid, frameIndex: slice.frame_index })
  }

  const viewer = (
    <WorkspaceViewer
      viewStore={viewStore}
      totalFiles={totalFiles}
      loadedFiles={loadedFiles}
      hasMore={hasMore}
      loadMore={loadMore}
      fill={wide}
      sliceMarks={sliceMarks}
      flashKey={wide ? focusRequestId : 0}
      error={error}
      frames={frames}
      loadingFrames={loadingFrames}
      overlaysVisible={overlaysVisible}
      onToggleOverlays={() => setOverlaysVisible((v) => !v)}
      overlays={viewerOverlays}
      focusSopUid={evidenceFocus?.sop}
      focusFrameIndex={evidenceFocus?.frameIndex}
      focusRequestId={focusRequestId}
      onActiveFrameChange={(fr) => {
        setActiveViewerFrame(fr)
        // Counted for the approve dialog: was any image of this case actually shown?
        const key = `${fr.sopInstanceUid || fr.fileName || ''}#${fr.frameIndex ?? 0}`
        if (!shownFramesRef.current.has(key)) {
          shownFramesRef.current.add(key)
          setImagesShown(shownFramesRef.current.size)
        }
      }}
      vhsEnabled={c.modality === 'XR'}
      vhsSpecies={vhsSpeciesFrom(c.patient.species)}
      onVhsCommit={immutable ? undefined : appendVhsToReport}
      cordEnabled={spineMr}
      onCordCommit={immutable ? undefined : appendCordToReport}
      onDistanceCommit={immutable ? undefined : appendDistanceToReport}
      onLevelMapAdd={immutable || !c.backendCaseId ? undefined : (item) => void addLevelMapSlice(item)}
      cropGetterRef={cropGetterRef}
      annotateEnabled={Boolean(c.backendCaseId && !immutable && c.backendFindings?.findings?.length)}
      annotateLabelOptions={annotateLabelOptions}
      selectedEvidenceId={evidenceFocus?.evidenceId ?? null}
      onAnnotateCommit={onAnnotateCommit}
      marks={caseMarks.marks}
      markAuthor={session?.email}
      onMarkFinish={immutable || !c.backendCaseId ? undefined : (mark) => void caseMarks.add(mark)}
      lesions={c.backendCaseId && canPaint(c.modality) ? lesions : undefined}
      lesionsLocked={immutable}
      footer={
        c.backendCaseId ? (
          <div className={wide ? 'flex max-h-[30%] shrink-0 border-t border-white/10 bg-[#0b1727]' : 'space-y-3'}>
            <ViewerMarksList
              marks={caseMarks.marks.filter((m) => !isKeyImage(m))}
              mySubject={session?.email}
              locked={immutable}
              flush={wide}
              error={
                caseMarks.failure
                  ? caseMarks.failure.kind === 'load'
                    ? t('viewerMarks.loadFailed')
                    : `${t('viewerMarks.saveFailed')} ${userErrorMessage(caseMarks.failure.error, t)}`
                  : null
              }
              onRetry={caseMarks.failure?.kind === 'load' ? caseMarks.reload : undefined}
              onShow={showMark}
              onDelete={(m) => void caseMarks.remove(m.mark_id)}
            />
            {canPaint(c.modality) ? (
              <LesionList painter={lesions} mySubject={session?.email} locked={immutable} flush={wide} onShow={showLesion} />
            ) : null}
            <KeyImagesList
              images={caseMarks.marks.filter(isKeyImage)}
              mySubject={session?.email}
              locked={immutable}
              flush={wide}
              current={currentKey}
              onToggle={shownSlice ? toggleKeyImage : undefined}
              inReport={(m) => isInPanels(figureSpecs, figureItemOf(m))}
              onAddToReport={caseRow.backendDraft ? (m) => void addKeyImage(m) : undefined}
              onShow={showMark}
              onDelete={(m) => void caseMarks.remove(m.mark_id)}
            />
          </div>
        ) : null
      }
    />
  )

  const spineBody = spineMr ? (
    <SpineMapCard
      bare
      figureSpecs={figureSpecs}
      texts={spineTexts}
      region={caseRow.anatomicalRegion}
      onJump={(slice, level) =>
        showInViewer({ evidenceId: `spine-${level}`, sop: slice.sop, frameIndex: slice.frameIndex ?? null })
      }
    />
  ) : null

  const findingsBody = (
    <div className="space-y-3">
      {provKind !== 'real' ? <ProvenanceBanner kind={provKind} detail={provModel} compact /> : null}
      {c.backendDraft?.generation?.applied_lesson_ids?.length ? (
        <p className="flex flex-wrap items-center gap-2 rounded-lg bg-violet-50 px-3 py-2 text-xs text-violet-900">
          <GraduationCap className="h-3.5 w-3.5" aria-hidden />
          {t('review.workspace.appliedLessons', { count: c.backendDraft.generation.applied_lesson_ids.length })}
          <button type="button" className="font-semibold underline" onClick={() => nav('/ai-dersleri')}>
            {t('review.workspace.viewLessons')}
          </button>
        </p>
      ) : null}
      {c.backendDraft?.generation?.auto_revision?.kept === 'revised' ? (
        <p className="flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {t('review.workspace.autoRevised', { count: c.backendDraft.generation.auto_revision.issues_before.length })}
        </p>
      ) : null}
      {c.backendDraft ? (
        <GroundingWarnings
          warnings={c.backendDraft.validation_warnings}
          checked={Boolean(c.backendDraft.generation?.prompt_version)}
          verdicts={c.backendDraft.warning_verdicts}
          onVerdict={onWarningVerdict}
          onJump={text ? jumpToSentence : undefined}
          canFix={canFixWarning}
          onFix={fixWarning}
          onShowFinding={showFindingAlias}
          minorChecks={minorChecks}
        />
      ) : null}
      <AIFindingsPanel
        headerExtra={
          provKind === 'real' ? (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-800 ring-1 ring-inset ring-sky-200"
              title={`${t('ai.provRealText')}${provModel ? ` · ${provModel}` : ''}`}
            >
              <Info className="h-3 w-3" aria-hidden />
              {provModel || t('ai.provRealLabel')}
            </span>
          ) : null
        }
        findings={c.backendFindings}
        analysisMode={
          (c.backendFindings?.source_kind || c.backendDraft?.generation?.source_kind || '')
            .toString()
            .toLowerCase() || undefined
        }
        selectedEvidenceId={evidenceFocus?.evidenceId ?? null}
        canVerify={role === 'expert' || role === 'admin'}
        onFocusEvidence={showInViewer}
        onReviewEvidence={(evidenceId, action, includeInReport) => {
          if (!c.backendCaseId) return
          void reviewCaseEvidence(c.backendCaseId, evidenceId, {
            action,
            include_in_report: includeInReport,
          })
            .then((sf) => {
              updateCase(c.id, { backendFindings: sf })
            })
            .catch((err: unknown) => {
              setError(err instanceof Error ? err.message : t('review.workspace.evidenceReviewFailed'))
            })
        }}
        onVerifyEvidence={(evidenceId, action) => {
          if (!c.backendCaseId) return
          void reviewCaseEvidence(c.backendCaseId, evidenceId, { action })
            .then((sf) => {
              updateCase(c.id, { backendFindings: sf })
            })
            .catch((err: unknown) => {
              setError(err instanceof Error ? err.message : t('review.workspace.verificationFailed'))
            })
        }}
      />
    </div>
  )

  const modelsBody = c.backendCaseId ? <ModelRunsPanel caseId={c.backendCaseId} /> : null

  const agreementLine = c.backendCaseId ? (
    <ModelAgreementLine caseId={c.backendCaseId} onOpen={() => openSection('models')} />
  ) : null

  const comparisonBlock =
    c.backendDraft?.comparison && c.backendCaseId ? (
      <ComparisonSection
        caseId={c.backendCaseId}
        comparison={c.backendDraft.comparison}
        editable={!immutable}
        onSaved={(draft) => updateCase(c.id, { backendDraft: draft })}
      />
    ) : null

  const pdfSection =
    pdfPreviewable && c.backendCaseId ? (
      <WorkspaceSection
        id="pdf"
        icon={<FileDown className="h-4 w-4" aria-hidden />}
        title={t('pdfPreview.title')}
        summary={t('wsSections.pdfSummary')}
        open={sectionOpen.pdf}
        onToggle={toggle('pdf')}
      >
        <PdfPreviewPanel bare caseId={c.backendCaseId} sections={text} figuresKey={JSON.stringify(figureSpecs)} />
      </WorkspaceSection>
    ) : null

  const figuresSection =
    showFigures && c.backendCaseId ? (
      <WorkspaceSection
        id="figures"
        icon={<ListOrdered className="h-4 w-4" aria-hidden />}
        title={t('wsSections.levelFigures')}
        badge={levelMapSlices || null}
        summary={levelMapSlices ? t('wsSections.figuresSummary', { n: levelMapSlices }) : t('wsSections.figuresEmpty')}
        open={sectionOpen.figures}
        onToggle={toggle('figures')}
      >
        <ReportFiguresCard
          bare
          caseId={c.backendCaseId}
          specs={figureSpecs}
          immutable={immutable}
          getCurrentItem={() => cropGetterRef.current?.() ?? null}
          onSaved={(draft) => updateCase(caseRow.id, { backendDraft: draft })}
          onError={(msg) => pushToast({ tone: 'error', title: t('figures.saveFailed'), body: msg })}
        />
      </WorkspaceSection>
    ) : null

  const priorStudies = isBackend ? (
    <div>
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t('patients.priorTitle')}</p>
      {/* Issue #108: radiologists read prior studies; linking is the referring vet's job. */}
      <PriorStudiesPanel caseId={canonicalizeCaseId(c.backendCaseId || c.id)} canLink={false} />
    </div>
  ) : null

  const techTools = (
    <TechToolsPanel
      caseKey={caseKey}
      immutable={immutable}
      saving={saving}
      resendingAi={resendingAi}
      onResend={() => void resendFullPipelineToAI()}
      onStopResend={() => resendAbortRef.current?.abort()}
      onDelete={() => setModal('sil')}
      versions={versions}
    />
  )

  const modals = (
    <>
      <DeleteCaseModal
        open={modal === 'sil'}
        deleting={deleting}
        patientName={caseRow.patient.name}
        caseNo={caseRow.no}
        caseKey={caseKey}
        onClose={() => setModal(null)}
        onConfirm={deleteCase}
      />

      <DecisionModal
        modal={modal}
        immutable={immutable}
        isBackendCase={caseKey.startsWith('case-')}
        reportableEvidenceCount={reportableEvidenceCount}
        approvalChecks={approvalChecks({
          text,
          draft: c.backendDraft,
          imagesAvailable: totalFiles > 0 || frames.length > 0,
          imagesShown,
        })}
        checkWarning={
          lesions.dirty || checkCounts.conflict || checkCounts.check || openSerious
            ? [
                lesions.dirty ? t('lesions.approveUnsaved') : '',
                openSerious ? t('readingRoom.approveWarnSerious', { n: openSerious }) : '',
                checkCounts.conflict ? t('readingRoom.approveWarnConflict', { n: checkCounts.conflict }) : '',
                checkCounts.check ? t('readingRoom.approveWarnCheck', { n: checkCounts.check }) : '',
                checkCounts.conflict || checkCounts.check ? t('readingRoom.approveWarnTail') : '',
              ]
                .filter(Boolean)
                .join(' ')
            : null
        }
        finalLook={
          <>
            {c.radiologistQuestions ? (
              <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sky-950">
                <p className="font-semibold">{t('finalLook.question')}</p>
                <p className="mt-1 max-h-32 overflow-y-auto whitespace-pre-line">{c.radiologistQuestions}</p>
              </div>
            ) : null}
            {text && caseKey.startsWith('case-') ? (
              <FinalLook
                caseId={caseKey}
                sections={text}
                acknowledged={ackedNotes}
                onNotes={setFinalNotes}
                onAcknowledge={(note, on) =>
                  setAckedNotes((prev) => {
                    const next = new Set(prev)
                    if (on) next.add(noteKey(note))
                    else next.delete(noteKey(note))
                    return next
                  })
                }
              />
            ) : null}
          </>
        }
        reason={reason}
        setReason={setReason}
        reasonCodes={reasonCodes}
        setReasonCodes={setReasonCodes}
        rememberLesson={rememberLesson}
        setRememberLesson={setRememberLesson}
        regenerating={regenerating}
        onClose={() => setModal(null)}
        onRegenerate={() => void regenerateWithAI()}
        onDecide={(action) => {
          // A reject submits the text with the decision and leaves the case: no autosave after it.
          if (action === 'reject' && text) rejectedRef.current = { rowId: caseRow.id, sections: text }
          void decide(action).then((done) => {
            if (done && action === 'reject') dropDraft(readerRef.current, caseKey)
          })
        }}
        care={approvalCare}
        setCare={setApprovalCare}
        notesPending={
          modal === 'approve' &&
          caseKey.startsWith('case-') &&
          Boolean(text) &&
          (finalNotes === null || finalNotes.some((n) => !ackedNotes.has(noteKey(n))))
        }
        seriousAck={{ count: openSerious, checked: ackedSerious, onChange: setAckedSerious }}
        conflictAck={{
          count: openConflicts.length,
          checked: ackedConflicts,
          onChange: setAckedConflicts,
          onOpenModels: () => {
            setModal(null)
            openSection('models')
          },
        }}
        recheck={modal === 'approve' && text ? (recheckInText(text.oneriler ?? '', true) ?? recheckInText(text.degerlendirme ?? '')) : null}
      />

      <ApprovedNextModal
        next={approvedNext?.next ?? null}
        waiting={approvedNext?.waiting ?? 0}
        onNext={() => {
          const target = approvedNext?.next ?? null
          setApprovedNext(null)
          void goAssigned(target)
        }}
        onReport={() => goToApprovedReport(caseKey)}
      />
    </>
  )

  if (wide) {
    return (
      <>
        {topBar}
        <ReadingRoom
          viewer={viewer}
          active={roomTab}
          onTab={setRoomTab}
          panelTop={
            <div className="space-y-2">
              {todoLine}
              {agreementLine}
            </div>
          }
          tabs={[
            {
              id: 'report',
              label: t('readingRoom.tabReport'),
              attention: Boolean(checkCounts.conflict),
              content: (
                <div className="space-y-4">
                  {questionsBox}
                  {aiDraftStrip}
                  <ReportSourcesBox draft={c.backendDraft} />
                  <LiveReportEditor
                    value={text}
                    onChange={setText}
                    disabled={immutable}
                    aiDraft={c.aiDraft ?? null}
                    draft={c.backendDraft}
                    findings={c.backendFindings}
                    frames={frames}
                    onShowFinding={showFindingAlias}
                    highlight={highlight}
                    study={{ modality: c.modality, region: c.anatomicalRegion }}
                  />
                  {comparisonBlock}
                  {pdfSection}
                  {figuresSection}
                </div>
              ),
            },
            {
              id: 'findings',
              label: t('readingRoom.tabFindings'),
              badge: findingsCount || null,
              attention: pendingMarks > 0,
              content: (
                <div className="space-y-5">
                  {findingsBody}
                  {spineBody ? (
                    <div>
                      <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                        <Spline className="h-3.5 w-3.5" aria-hidden />
                        {t('spineMap.title')}
                      </p>
                      {spineBody}
                    </div>
                  ) : null}
                </div>
              ),
            },
            ...(modelsBody
              ? [{ id: 'models', label: t('modelRuns.tab'), content: modelsBody }]
              : []),
            {
              id: 'patient',
              label: t('readingRoom.tabPatient'),
              attention: Boolean(c.radiologistQuestions),
              content: (
                <div className="space-y-5">
                  <div>{clinicalBody}</div>
                  {priorStudies}
                </div>
              ),
            },
            {
              id: 'history',
              label: t('readingRoom.tabHistory'),
              content: techTools,
            },
          ]}
        />
        {modals}
      </>
    )
  }

  return (
    <>
      {topBar}

      <div className="mx-auto max-w-[1080px] space-y-3">
        {todoLine}
        {agreementLine}
        {questionsBox}

        <WorkspaceSection
          id="clinical"
          icon={<Stethoscope className="h-4 w-4" aria-hidden />}
          title={t('wsSections.clinical')}
          summary={clinicalText || t('review.workspace.noClinicalHistory')}
          open={sectionOpen.clinical}
          onToggle={toggle('clinical')}
        >
          {clinicalBody}
        </WorkspaceSection>

        <WorkspaceSection
          id="images"
          icon={<ImageIcon className="h-4 w-4" aria-hidden />}
          title={t('wsSections.images')}
          badge={frames.length || null}
          summary={loadingFrames ? t('wsSections.imagesLoading') : frames.length ? t('wsSections.imagesSummary') : t('wsSections.noImages')}
          open={sectionOpen.images}
          onToggle={toggle('images')}
          keepMounted
        >
          {viewer}
        </WorkspaceSection>

        {spineBody ? (
          <WorkspaceSection
            id="spine"
            icon={<Spline className="h-4 w-4" aria-hidden />}
            title={t('spineMap.title')}
            badge={spineMarked || null}
            summary={spineMarked ? t('wsSections.spineSummary', { n: spineMarked }) : t('wsSections.spineEmpty')}
            open={sectionOpen.spine}
            onToggle={toggle('spine')}
          >
            {spineBody}
          </WorkspaceSection>
        ) : null}

        <WorkspaceSection
          id="findings"
          icon={<Sparkles className="h-4 w-4" aria-hidden />}
          title={t('wsSections.findings')}
          badge={findingsCount || null}
          summary={findingsCount ? t('wsSections.findingsSummary') : t('wsSections.noFindings')}
          open={sectionOpen.findings}
          onToggle={toggle('findings')}
        >
          {findingsBody}
        </WorkspaceSection>

        {modelsBody ? (
          <WorkspaceSection
            id="models"
            icon={<Layers className="h-4 w-4" aria-hidden />}
            title={t('modelRuns.tab')}
            summary={t('modelRuns.summary')}
            open={sectionOpen.models}
            onToggle={toggle('models')}
          >
            {modelsBody}
          </WorkspaceSection>
        ) : null}

        <WorkspaceSection
          id="report"
          icon={<FileText className="h-4 w-4" aria-hidden />}
          title={t('wsSections.report')}
          badge={immutable ? t('wsSections.approved') : t('wsSections.draft')}
          summary={impressionLine || t('wsSections.reportEmpty')}
          open={sectionOpen.report}
          onToggle={toggle('report')}
        >
          <div className="space-y-4">
            {aiDraftStrip}
            <ReportSourcesBox draft={c.backendDraft} />
            {!immutable && text ? (
              <div className="flex justify-end">
                <TemplateMenu
                  value={text}
                  onChange={setText}
                  study={{ modality: c.modality, region: c.anatomicalRegion }}
                />
              </div>
            ) : null}
            <ReportDocumentEditor
              caseData={c}
              value={text}
              onChange={setText}
              disabled={immutable}
              aiDraft={c.aiDraft ?? null}
              findings={c.backendFindings}
              frames={frames}
              sectionAction={(key) => (
                <PhraseMenu
                  section={key}
                  sectionLabel={sectionLabels[key]}
                  currentText={text[key] ?? ''}
                  api={phrases}
                  onInsert={(add) => setText({ ...text, [key]: appendPhrase(text[key] ?? '', add) })}
                />
              )}
            />
            {comparisonBlock}
          </div>
        </WorkspaceSection>

        {pdfSection}
        {figuresSection}

        <WorkspaceSection
          id="history"
          icon={<History className="h-4 w-4" aria-hidden />}
          title={t('wsSections.history')}
          badge={versions.length || null}
          summary={t('wsSections.historySummary')}
          open={sectionOpen.history}
          onToggle={toggle('history')}
        >
          <div className="space-y-5">
            {priorStudies}
            {techTools}
          </div>
        </WorkspaceSection>
      </div>

      {modals}
    </>
  )
}

const TODO_STEP =
  'vm-todo inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 font-medium text-slate-700 ring-1 ring-inset ring-slate-200 transition hover:bg-teal-50 hover:text-teal-800 hover:ring-teal-200'
const TODO_NUM = 'vm-todo-num flex h-4 w-4 items-center justify-center rounded-full bg-teal-600 text-[10px] font-bold text-white'

/** The case an editor text belongs to: backend key for saving, store row id for updates. */
type DraftOwner = { key: string; rowId: string }

function draftOwnerOf(c: VetCase | undefined | null): DraftOwner | null {
  return c ? { key: canonicalizeCaseId(c.backendCaseId || c.id), rowId: c.id } : null
}
