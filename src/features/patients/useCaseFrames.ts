import { useCallback, useEffect, useRef, useState } from 'react'
import { downloadCaseDicomFiles, listCaseDicomFiles, type CaseDicomFileList } from '../../shared/api'
import { ApiError } from '../../shared/api/client'
import { MAX_VIEWER_FRAMES } from '../../shared/lib/dicomFolder'
import { cacheCaseDicomFiles, loadCachedCaseDicomFiles } from '../../shared/lib/dicomCaseCache'
import { buildDicomPreviews, sortFramesSpatially, type DicomFramePreview } from '../../shared/lib/dicomPreview'

export type CaseFramesState = {
  frames: DicomFramePreview[]
  loading: boolean
  empty: boolean
  error: string | null
  /** Number of unique DICOM files, not the number of decoded frames. Null if listing failed. */
  total: number | null
  loadedFiles: number
  loadingMore: boolean
  moreError: boolean
  loadMore: () => void
  retry: () => void
}

type Listed = CaseDicomFileList['files']
type Snapshot = Omit<CaseFramesState, 'loadMore' | 'retry'> & { caseId: string | null }

function initial(caseId: string | null): Snapshot {
  return { caseId, frames: [], loading: Boolean(caseId), empty: !caseId, error: null, total: null, loadedFiles: 0, loadingMore: false, moreError: false }
}

const message = (err: unknown) => err instanceof Error ? err.message : String(err)
const accessDenied = (err: unknown) => err instanceof ApiError && [401, 403, 404].includes(err.status)

/** Comparison downloads in file batches. A cached subset has no reliable server position,
 * so the online listing is authoritative; cache is only a fallback if the server is unavailable. */
export function useCaseFrames(caseId: string | null): CaseFramesState {
  const [state, setState] = useState<Snapshot>(() => initial(caseId))
  const [attempt, setAttempt] = useState(0)
  const listing = useRef<Listed | null>(null)
  const loaded = useRef(0)
  const active = useRef<{ caseId: string | null; controller: AbortController } | null>(null)
  const busy = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    active.current = { caseId, controller }
    listing.current = null
    loaded.current = 0
    busy.current = false
    const current = () => !controller.signal.aborted
    setState((prev) => prev.caseId === caseId && prev.frames.length
      ? { ...prev, loading: true, error: null, total: null, loadingMore: false, moreError: false }
      : initial(caseId))
    if (!caseId) return () => controller.abort()

    void (async () => {
      try {
        const reply = await listCaseDicomFiles(caseId, { signal: controller.signal })
        if (!current()) return
        // An index is the server's download identity. Never request it twice in one series of batches.
        const files = [...new Map(reply.files.map((f) => [f.index, f])).values()]
        listing.current = files
        if (!files.length) {
          setState({ ...initial(caseId), loading: false, empty: true, total: 0 })
          return
        }
        const batch = files.slice(0, MAX_VIEWER_FRAMES)
        const downloaded = await downloadCaseDicomFiles(caseId, batch, { signal: controller.signal })
        if (!current()) return
        if (downloaded.length !== batch.length) throw new Error('Incomplete DICOM download')
        const previews = await buildDicomPreviews(downloaded, { signal: controller.signal })
        if (!current()) return
        if (!previews.length) throw new Error('DICOM files could not be decoded')
        loaded.current = batch.length
        setState({ ...initial(caseId), frames: previews, loading: false, empty: false, total: files.length, loadedFiles: batch.length })
        // Best-effort fallback. Storage failure must not fail an online comparison.
        void cacheCaseDicomFiles(caseId, downloaded).catch(() => {})
      } catch (err) {
        if (!current()) return
        listing.current = null
        if (accessDenied(err)) {
          setState({ ...initial(caseId), loading: false, error: message(err) })
          return
        }
        // Retain already shown images of this case on retry; otherwise look in the local cache.
        try {
          const cached = await loadCachedCaseDicomFiles(caseId)
          const first = cached?.slice(0, MAX_VIEWER_FRAMES) ?? []
          const previews = first.length ? await buildDicomPreviews(first, { signal: controller.signal }) : []
          if (!current()) return
          setState((prev) => ({
            ...initial(caseId),
            frames: prev.caseId === caseId && prev.frames.length ? prev.frames : previews,
            loadedFiles: prev.caseId === caseId && prev.frames.length ? prev.loadedFiles : first.length,
            loading: false,
            error: message(err),
          }))
        } catch {
          if (current()) setState((prev) => ({ ...prev, loading: false, empty: false, total: null, error: message(err) }))
        }
      }
    })()
    return () => controller.abort()
  }, [caseId, attempt])

  const loadMore = useCallback(() => {
    const listed = listing.current
    const request = active.current
    if (!caseId || !listed || request?.caseId !== caseId || request.controller.signal.aborted || busy.current || loaded.current >= listed.length) return
    const { controller } = request
    // The ref is set synchronously, before React can render the disabled button.
    busy.current = true
    const next = listed.slice(loaded.current, loaded.current + MAX_VIEWER_FRAMES)
    setState((prev) => ({ ...prev, loadingMore: true, moreError: false }))
    void (async () => {
      try {
        const files = await downloadCaseDicomFiles(caseId, next, { signal: controller.signal })
        if (controller.signal.aborted) return
        if (files.length !== next.length) throw new Error('Incomplete DICOM download')
        const previews = await buildDicomPreviews(files, { signal: controller.signal })
        if (controller.signal.aborted) return
        if (!previews.length) throw new Error('DICOM files could not be decoded')
        loaded.current += next.length
        const count = loaded.current
        // Each batch is sorted independently by the decoder. Merge in spatial order as
        // the server's download indices do not necessarily follow the anatomical order.
        setState((prev) => ({ ...prev, frames: sortFramesSpatially([...prev.frames, ...previews]), loadedFiles: count }))
      } catch (err) {
        if (controller.signal.aborted) return
        if (accessDenied(err)) {
          // Access can be revoked between pages. Do not leave the previous images visible.
          listing.current = null
          loaded.current = 0
          setState({ ...initial(caseId), loading: false, error: message(err) })
        } else {
          setState((prev) => ({ ...prev, moreError: true }))
        }
      } finally {
        if (!controller.signal.aborted) {
          busy.current = false
          setState((prev) => ({ ...prev, loadingMore: false }))
        }
      }
    })()
  }, [caseId])

  const retry = useCallback(() => setAttempt((n) => n + 1), [])
  return { ...(state.caseId === caseId ? state : initial(caseId)), loadMore, retry }
}
