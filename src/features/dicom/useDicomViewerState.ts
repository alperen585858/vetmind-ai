import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MAX_VIEWER_FRAMES } from '../../shared/lib/dicomFolder'
import { buildDicomFramePreviews, sortFramesSpatially, type DicomFramePreview } from '../../shared/lib/dicomPreview'
import {
  decodedBytesEstimate,
  headerPlaceholderFrame,
  headerSeriesKey,
  readDicomHeader,
  type DicomHeader,
} from '../../shared/lib/dicomHeaders'
import { dicomSourceFileOf } from '../../shared/lib/dicomSourceFile'

type SeriesInstanceRef = { sopInstanceUid?: string; file?: File; seriesKey: string }

/**
 * Decoded pixels kept for the viewer. Above this the least recently requested files of
 * other series are released (they decode again if revisited). 96 files of 1024 × 1024
 * already take ~384 MiB of Float32 pixels, so the cap only bites on very large studies.
 */
export const VIEWER_PIXEL_BUDGET_BYTES = 512 * 1024 * 1024

/** Every picked file's header, read without pixel data (cached per File). */
export function useDicomHeaders(files: File[]) {
  const [state, setState] = useState<{ files: File[]; headers: Map<File, DicomHeader> }>({ files: [], headers: new Map() })
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const headers = new Map<File, DicomHeader>()
      for (let i = 0; i < files.length; i++) {
        if (cancelled) return
        headers.set(files[i]!, await readDicomHeader(files[i]!))
        // Publish progress in chunks so a 1000-file study shows its series as they appear.
        if ((i + 1) % 64 === 0 && !cancelled) setState({ files, headers: new Map(headers) })
        if (i % 16 === 15) await new Promise((r) => setTimeout(r, 0))
      }
      if (!cancelled) setState({ files, headers })
    })()
    return () => {
      cancelled = true
    }
  }, [files])
  const complete = state.files === files && state.headers.size === files.length
  return { headers: state.headers, headersLoading: !complete && files.length > 0 }
}

/** Keep `requested` within the pixel budget; never drop `keep` or the first viewer budget. */
export function evict(requested: File[], keep: Set<File>, headers: Map<File, DicomHeader>): File[] {
  let bytes = requested.reduce((n, f) => n + decodedBytesEstimate(headers.get(f)), 0)
  const out = [...requested]
  for (let i = 0; i < out.length && bytes > VIEWER_PIXEL_BUDGET_BYTES && out.length > MAX_VIEWER_FRAMES; ) {
    const file = out[i]!
    if (keep.has(file)) {
      i += 1
      continue
    }
    bytes -= decodedBytesEstimate(headers.get(file))
    out.splice(i, 1)
  }
  return out
}

/** In-browser viewer state for the picked DICOM files (#79 moved upload into New Case). */
export function useDicomViewerState(dicomFiles: File[]) {
  const [framesLoading, setFramesLoading] = useState(false)
  const [frames, setFrames] = useState<DicomFramePreview[]>([])
  const [activeSeriesKey, setActiveSeriesKey] = useState<string | null>(null)
  const [activeSopUid, setActiveSopUid] = useState<string | null>(null)
  const [focusSopUid, setFocusSopUid] = useState<string | null>(null)
  const [focusRequestId, setFocusRequestId] = useState(0)
  const { headers, headersLoading } = useDicomHeaders(dicomFiles)

  // Files the viewer should decode, least recently requested first. Starts with the first
  // MAX_VIEWER_FRAMES files; grows through "load more" and through picking an unloaded series.
  const [requestedState, setRequestedState] = useState<{ files: File[]; requested: File[] }>({ files: [], requested: [] })
  const requested = useMemo(() => {
    if (requestedState.files === dicomFiles) return requestedState.requested
    const present = new Set(dicomFiles)
    const kept = requestedState.requested.filter((f) => present.has(f))
    if (kept.length >= MAX_VIEWER_FRAMES) return kept
    const keptSet = new Set(kept)
    const fill = dicomFiles.filter((f) => !keptSet.has(f)).slice(0, MAX_VIEWER_FRAMES - kept.length)
    return [...kept, ...fill]
  }, [dicomFiles, requestedState])

  const request = useCallback(
    (more: File[]) => {
      if (!more.length) return
      const add = new Set(more)
      const next = evict([...requested.filter((f) => !add.has(f)), ...more], add, headers)
      setRequestedState({ files: dicomFiles, requested: next })
    },
    [dicomFiles, headers, requested],
  )

  // Decode only files that are not decoded yet; drop pixels of files no longer requested.
  const decoded = useRef(new Map<File, DicomFramePreview[]>())
  const wantedRef = useRef(new Set<File>())
  useEffect(() => {
    let cancelled = false
    const wanted = new Set(requested)
    wantedRef.current = wanted
    for (const file of decoded.current.keys()) if (!wanted.has(file)) decoded.current.delete(file)
    const publish = () => setFrames(sortFramesSpatially(requested.flatMap((f) => decoded.current.get(f) ?? [])))
    const missing = requested.filter((f) => !decoded.current.has(f))
    if (!missing.length) {
      publish()
      setFramesLoading(false)
      return
    }
    setFramesLoading(true)
    void (async () => {
      for (let i = 0; i < missing.length; i++) {
        const file = missing[i]!
        const previews = await buildDicomFramePreviews(file)
        if (cancelled) {
          // Finished work stays useful only if the newer request still wants this file.
          if (wantedRef.current.has(file)) decoded.current.set(file, previews)
          return
        }
        decoded.current.set(file, previews)
        if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0))
      }
      if (!cancelled) {
        publish()
        setFramesLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [requested])

  const loadedFiles = useMemo(() => new Set(requested), [requested])

  /** Undecoded files as metadata-only rows, so the series tree shows every file in its series. */
  const decodedFiles = useMemo(() => new Set(frames.map((f) => dicomSourceFileOf(f))), [frames])
  const headerFrames = useMemo(() => {
    const out: DicomFramePreview[] = []
    for (const file of dicomFiles) {
      if (decodedFiles.has(file)) continue
      const h = headers.get(file)
      if (h?.ok) out.push(headerPlaceholderFrame(file, h))
    }
    return out
  }, [dicomFiles, headers, decodedFiles])

  const seriesFiles = useCallback(
    (key: string) => dicomFiles.filter((f) => {
      const h = headers.get(f)
      return h?.ok && headerSeriesKey(h) === key
    }),
    [dicomFiles, headers],
  )

  const loadMore = useCallback(() => {
    // Prefer the rest of the series being viewed, then the next files in the selection.
    const active = activeSeriesKey ? seriesFiles(activeSeriesKey).filter((f) => !loadedFiles.has(f)) : []
    const pool = active.length ? active : dicomFiles.filter((f) => !loadedFiles.has(f))
    request(pool.slice(0, MAX_VIEWER_FRAMES))
  }, [activeSeriesKey, dicomFiles, loadedFiles, request, seriesFiles])

  const onActiveFrameChange = useCallback((frame: DicomFramePreview) => {
    if (frame.sopInstanceUid) setActiveSopUid(frame.sopInstanceUid)
    if (frame.seriesInstanceUid) setActiveSeriesKey(frame.seriesInstanceUid)
    else if (frame.seriesDescription) setActiveSeriesKey(`desc:${frame.seriesDescription}`)
    else setActiveSeriesKey(null)
  }, [])

  const selectInstance = useCallback(
    (ref: SeriesInstanceRef) => {
      setActiveSeriesKey(ref.seriesKey)
      if (ref.file && !loadedFiles.has(ref.file)) {
        // Load a window of the picked file's series around it, not just one slice.
        const series = seriesFiles(ref.seriesKey)
        const at = Math.max(0, series.indexOf(ref.file))
        const start = Math.max(0, Math.min(at - MAX_VIEWER_FRAMES / 2, series.length - MAX_VIEWER_FRAMES))
        const slice = series.length ? series.slice(start, start + MAX_VIEWER_FRAMES) : [ref.file]
        request(slice.includes(ref.file) ? slice : [...slice, ref.file])
      }
      if (ref.sopInstanceUid) {
        setActiveSopUid(ref.sopInstanceUid)
        setFocusSopUid(ref.sopInstanceUid)
        setFocusRequestId((n) => n + 1)
      }
    },
    [loadedFiles, request, seriesFiles],
  )

  const resetSelection = useCallback(() => {
    setActiveSeriesKey(null)
    setActiveSopUid(null)
    setFocusSopUid(null)
  }, [])

  const headerList = useMemo(() => dicomFiles.map((f) => headers.get(f)).filter((h): h is DicomHeader => Boolean(h?.ok)), [dicomFiles, headers])

  return {
    frames,
    framesLoading,
    /** Headers of every picked file (patient check, series count); grows while reading. */
    headers: headerList,
    headersLoading,
    headerFrames,
    loadedCount: requested.length,
    totalFiles: dicomFiles.length,
    loadMore,
    activeSeriesKey,
    activeSopUid,
    focusSopUid,
    focusRequestId,
    onActiveFrameChange,
    selectInstance,
    resetSelection,
  }
}

export type DicomViewerState = ReturnType<typeof useDicomViewerState>
