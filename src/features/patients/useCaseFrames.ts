import { useCallback, useEffect, useRef, useState } from 'react'
import { downloadCaseDicomFiles, listCaseDicomFiles, type CaseDicomFileList } from '../../shared/api'
import { MAX_VIEWER_FRAMES } from '../../shared/lib/dicomFolder'
import { cacheCaseDicomFiles, loadCachedCaseDicomFiles } from '../../shared/lib/dicomCaseCache'
import { buildDicomPreviews, type DicomFramePreview } from '../../shared/lib/dicomPreview'

export type CaseFramesState = {
  frames: DicomFramePreview[]
  loading: boolean
  /** True when the case has no stored DICOM (e.g. a scenario case). */
  empty: boolean
  error: string | null
  /** Files in the whole study; `frames` may be only the first part of it (#292). */
  total: number
  loadingMore: boolean
  /** Download the next part of the study (MAX_VIEWER_FRAMES files at a time). */
  loadMore: () => void
}

type Listed = CaseDicomFileList['files']

/**
 * DICOM frames of a backend case: browser cache first, then the case's quarantined files.
 * Large studies come in parts; `total` is the real size and `loadMore` fetches the next part.
 */
export function useCaseFrames(caseId: string | null): CaseFramesState {
  const [frames, setFrames] = useState<DicomFramePreview[]>([])
  const [status, setStatus] = useState({ loading: Boolean(caseId), empty: false, error: null as string | null })
  const [total, setTotal] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const listing = useRef<Listed | null>(null)
  const loaded = useRef(0)
  const generation = useRef(0)

  useEffect(() => {
    const gen = ++generation.current
    listing.current = null
    loaded.current = 0
    setFrames([])
    setTotal(0)
    setLoadingMore(false)
    if (!caseId) {
      setStatus({ loading: false, empty: true, error: null })
      return
    }
    setStatus({ loading: true, empty: false, error: null })
    void (async () => {
      try {
        const listed = await listCaseDicomFiles(caseId).then((l) => l.files).catch(() => null)
        if (gen !== generation.current) return
        listing.current = listed
        let files = await loadCachedCaseDicomFiles(caseId)
        if (!files?.length && listed?.length) {
          files = await downloadCaseDicomFiles(caseId, listed.slice(0, MAX_VIEWER_FRAMES))
          if (files.length) void cacheCaseDicomFiles(caseId, files)
        }
        if (gen !== generation.current) return
        if (!files?.length) {
          setStatus({ loading: false, empty: true, error: null })
          return
        }
        const first = files.slice(0, MAX_VIEWER_FRAMES)
        const previews = await buildDicomPreviews(first)
        if (gen !== generation.current) return
        loaded.current = first.length
        setFrames(previews)
        setTotal(Math.max(listed?.length ?? 0, first.length))
        setStatus({ loading: false, empty: false, error: null })
      } catch (err) {
        if (gen === generation.current) {
          setStatus({ loading: false, empty: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
    })()
  }, [caseId])

  const loadMore = useCallback(() => {
    const listed = listing.current
    if (!caseId || !listed || loaded.current >= listed.length || loadingMore) return
    const gen = generation.current
    const next = listed.slice(loaded.current, loaded.current + MAX_VIEWER_FRAMES)
    setLoadingMore(true)
    void (async () => {
      try {
        const files = await downloadCaseDicomFiles(caseId, next)
        const previews = await buildDicomPreviews(files)
        if (gen !== generation.current) return
        loaded.current += files.length
        setFrames((prev) => [...prev, ...previews])
      } catch {
        // The loaded part stays usable; the button stays for another try.
      } finally {
        if (gen === generation.current) setLoadingMore(false)
      }
    })()
  }, [caseId, loadingMore])

  return { frames, ...status, total, loadingMore, loadMore }
}
