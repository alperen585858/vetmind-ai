import { useCallback, useEffect, useRef, useState } from 'react'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { currentActorId } from '../../../shared/auth/session'
import { toastErrorBody } from '../../../shared/lib/apiErrors'
import { canonicalizeCaseId, isBackendCaseId } from '../../../shared/lib/caseId'
import { buildDicomPreviews, type DicomFramePreview } from '../../../shared/lib/dicomPreview'
import { MAX_VIEWER_FRAMES } from '../../../shared/lib/dicomFolder'
import { needsSmartPick, pickViewerFiles } from '../../../shared/lib/viewerFilePick'
import {
  BackendUnavailableError,
  PollingCancelledError,
  fetchCaseDicomFiles,
  listBackendWorklist,
  listReportVersions,
} from '../../../shared/api'
import type { BackendCaseSummary, VetCase } from '../../../shared/types'

export interface ReportVersionRow {
  version: number
  immutable: boolean
  status: string
}

function markedSops(c: VetCase): string[] {
  return (c.backendFindings?.findings ?? []).flatMap((f) =>
    (f.evidence_references ?? []).flatMap((e) => (e.sop_instance_uid && e.review_status !== 'rejected' ? [e.sop_instance_uid] : [])),
  )
}

const NO_FRAMES: DicomFramePreview[] = []

/** DICOM frames of the case, with one retry for the brief 404 during analyze handoff. */
export function useCaseFrames(c: VetCase | undefined) {
  const { t } = useLocale()
  // Flips once when the full record (study + marks) arrives for a study too big to load whole.
  const smart = needsSmartPick(c?.dicomStudy, c ? markedSops(c) : [], MAX_VIEWER_FRAMES)
  const identity = c?.backendCaseId || c?.id
  const [budgetState, setBudgetState] = useState({ identity, limit: MAX_VIEWER_FRAMES })
  const budget = budgetState.identity === identity ? budgetState.limit : MAX_VIEWER_FRAMES
  const [totalFiles, setTotalFiles] = useState(0)
  // Frames remember which case they belong to: after a switch to another case, the previous
  // patient's images are never handed to the viewer, not even for one render.
  const [framesOf, setFramesOf] = useState<{ key: string | null; frames: DicomFramePreview[] }>({ key: null, frames: [] })
  const currentKey = c ? canonicalizeCaseId(c.backendCaseId || c.id) : null
  const frames = framesOf.key === currentKey ? framesOf.frames : NO_FRAMES
  // Case whose complete frame set is already on screen.
  const shownCaseRef = useRef<string | null>(null)
  const [loadingFrames, setLoadingFrames] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!c) return
    let cancelled = false
    const ac = new AbortController()
    setLoadingFrames(true)
    setError(null)
    void (async () => {
      const caseKey = canonicalizeCaseId(c.backendCaseId || c.id)
      const load = async () => {
        // Fetches all linked DICOM ingests (primary + attachment_refs); decode yields for large studies.
        // Big studies: series the AI marked are loaded first so every report chip can open its slice.
        const study = c.dicomStudy
        const sops = markedSops(c)
        const files = await fetchCaseDicomFiles(caseKey, budget, (list) => {
          if (!cancelled) setTotalFiles(list.length)
          return pickViewerFiles(list, study, sops, budget)
        }, { signal: ac.signal })
        if (cancelled) return
        // First load of a case: show frames as they decode. A reload ("load more") keeps the
        // frames already shown until the full set is ready, so the viewer never shrinks.
        const progressive = shownCaseRef.current !== caseKey
        const decoded = await buildDicomPreviews(files, {
          signal: ac.signal,
          framesIntervalMs: 150,
          onFrames: progressive ? (partial) => { if (!cancelled) setFramesOf({ key: caseKey, frames: partial }) } : undefined,
        })
        if (cancelled) return
        shownCaseRef.current = caseKey
        setFramesOf({ key: caseKey, frames: decoded })
      }
      try {
        await load()
      } catch (firstErr) {
        if (cancelled) return
        const firstName = firstErr instanceof Error ? firstErr.name : ''
        if (firstName === 'AbortError' || firstErr instanceof PollingCancelledError) return
        // One retry: backend reload / brief 404 during analyze handoff.
        try {
          await new Promise((r) => setTimeout(r, 400))
          if (cancelled) return
          await load()
        } catch (err) {
          if (cancelled) return
          setFramesOf({ key: caseKey, frames: [] })
          const raw =
            err instanceof BackendUnavailableError
              ? err.message
              : err instanceof Error
                ? err.message
                : t('review.workspace.dicomLoadFailed')
          setError(/case not found/i.test(raw) ? t('review.workspace.dicomCaseMissing') : raw)
        }
      } finally {
        if (!cancelled) setLoadingFrames(false)
      }
    })()
    return () => {
      cancelled = true
      ac.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the case identity changes
  }, [c?.id, c?.backendCaseId, t, smart, budget])

  return { frames, loadingFrames, error, setError, totalFiles,
    loadedFiles: loadingFrames ? 0 : Math.min(budget, totalFiles),
    hasMore: budget < totalFiles,
    loadMore: () => setBudgetState({ identity, limit: budget + MAX_VIEWER_FRAMES }),
  }
}

/** Report version history; `refresh` re-reads it after review actions. */
export function useReportVersions(c: VetCase | undefined) {
  const { pushToast } = useApp()
  const { t } = useLocale()
  const [versions, setVersions] = useState<ReportVersionRow[]>([])

  useEffect(() => {
    if (!c) return
    if (!c.backendCaseId && !isBackendCaseId(c.id)) return
    const caseKey = canonicalizeCaseId(c.backendCaseId || c.id)
    void listReportVersions(caseKey)
      .then((v) => setVersions(v.map((x) => ({ version: x.version, immutable: x.immutable, status: x.status }))))
      .catch((err) => {
        setVersions([])
        pushToast({
          tone: 'error',
          title: t('review.workspace.versionsLoadFailed'),
          body: toastErrorBody(err, t),
        })
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch on case identity / status change
  }, [c?.id, c?.backendCaseId, c?.status, pushToast, t])

  const refresh = useCallback(async (caseKey: string) => {
    const history = await listReportVersions(caseKey)
    setVersions(history.map((x) => ({ version: x.version, immutable: x.immutable, status: x.status })))
  }, [])

  return { versions, refresh }
}

/** Cases assigned to this radiologist that wait for a review. */
export const listAssignedWaiting = () => listBackendWorklist({ status: 'awaiting_review', assigned_to: currentActorId() })

/** The radiologist's waiting cases (assigned cases first; falls back to all waiting ones). */
export function useWorklist(caseId: string) {
  const { pushToast } = useApp()
  const { t } = useLocale()
  const [worklist, setWorklist] = useState<BackendCaseSummary[]>([])

  useEffect(() => {
    void listAssignedWaiting()
      .then(setWorklist)
      .catch(() =>
        listBackendWorklist({ status: 'awaiting_review' })
          .then(setWorklist)
          .catch((err) => {
            setWorklist([])
            pushToast({
              tone: 'error',
              title: t('review.workspace.worklistLoadFailed'),
              body: toastErrorBody(err, t),
            })
          }),
      )
  }, [caseId, pushToast, t])

  return worklist
}

/** Evidence the radiologist accepted (or edited) and marked for the report. */
export function countReportableEvidence(c: VetCase | undefined): number {
  let n = 0
  for (const f of c?.backendFindings?.findings ?? []) {
    for (const ev of f.evidence_references ?? []) {
      if (!ev.include_in_report) continue
      if (ev.review_status !== 'accepted' && ev.review_status !== 'edited') continue
      n += 1
    }
  }
  return n
}
