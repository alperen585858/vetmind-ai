import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type WheelEvent,
} from 'react'
import {
  ChevronLeft,
  ChevronRight,
  ImageOff,
  Maximize2,
  Minimize2,
} from 'lucide-react'
import {
  autoWindow,
  frameKey,
  groupFramesBySeries,
  renderFrameToCanvas,
  roiStats,
  type DicomFramePreview,
} from '../lib/dicomPreview'
import { previewErrorText } from '../lib/previewErrorText'
import { useLocale } from '../shell/LocaleContext'
import { VhsGuideModal } from './VhsGuideModal'
import { indexFor, positionOf, sameView, type ViewSyncState } from './viewerSync'
import { shouldShowVhsGuide } from './vhsGuidePref'
import { computeVhs, VHS_POINT_COUNT, type Point as VhsPoint, type VhsResult, type VhsSpecies } from '../lib/vhs'
import {
  applyHandleDrag,
  assertAnnotateViewAllowed,
  bboxValidForSave,
  clampBBoxToImage,
  clientToNativePixel,
  hitTestBBox,
  normalizeBBox,
  type HitHandle,
  type NativeBBox,
} from './viewerCoords'
import { AnnotatePanel } from './viewer/AnnotatePanel'
import {
  ToolButton,
  presetsFor,
  formatDistance,
  type AnnotateCommitPayload,
  type AnnotateLabelChoice,
  type AnnotateLabelOption,
  type EvidenceBox,
  type Tool,
} from './viewer/viewerParts'
import { SeriesStrip } from './viewer/SeriesStrip'
import { ViewerToolbar } from './viewer/ViewerToolbar'
import { VhsStatusBar } from './viewer/VhsStatusBar'
import { CordStatusBar, type CordCommit } from './viewer/CordStatusBar'
import { computeCordLesion, CORD_POINT_COUNT } from '../lib/cordLesion'
import { LevelStatusBar } from './viewer/LevelStatusBar'
import { ArrowStatusBar } from './viewer/ArrowStatusBar'
import { levelItems as buildLevelItems, levelMarks, type LevelDirection } from '../lib/levelMap'
import type { FigureArrow, FigureArrowColor, FigureCrop, FigureItem } from '../types/report'
import { EvidenceLayer } from './viewer/EvidenceLayer'
import { fitImage } from './viewer/fitImage'
import { DistanceStatusBar, type DistanceCommit } from './viewer/DistanceStatusBar'
import { MeasurementLayer, type DraftAnnotate, type LineSegment } from './viewer/MeasurementLayer'
import { ANGLE_IDLE, angleClick, angleDegrees, angleMove, type AngleState } from './viewer/angleTool'
import { ViewerFooter } from './viewer/ViewerFooter'
import { ComparePanel, FrameInfoOverlay } from './viewer/ViewerOverlays'
import { SliceScrubber, type ScrubberMark } from './viewer/SliceScrubber'
import { nextMarkedIndex, type SliceMark } from '../lib/sliceMarks'
import { angleMark, arrowMark, cordMark, distanceMark, marksOnSlice, vhsMark } from '../lib/viewerMarks'
import type { ViewerMark, ViewerMarkInput } from '../api/marks'
import { SavedMarksLayer } from './viewer/SavedMarksLayer'
import { LesionLayer, type Brush } from './viewer/LesionLayer'
import { LesionStatusBar } from './viewer/LesionStatusBar'
import type { LesionPainter } from '../hooks/useLesionMasks'
import { canPaint, sliceKey } from '../lib/lesionMask'
import type { SavedView, ViewStore } from '../lib/viewerView'

export type { AnnotateCommitPayload, AnnotateLabelOption } from './viewer/viewerParts'

const MAX_FIGURE_ARROWS = 8

const markSlice = (f: DicomFramePreview) => ({ sopInstanceUid: f.sopInstanceUid ?? '', frameIndex: f.frameIndex ?? 0 })

export function DicomViewer({
  frames,
  loading = false,
  className = '',
  onActiveFrameChange,
  focusSopUid,
  focusFrameIndex,
  focusRequestId = 0,
  aiOverlayBbox,
  aiOverlayStyle = 'ai',
  aiOverlayLabel,
  overlays,
  annotateEnabled = false,
  annotateLabelOptions = [],
  selectedEvidenceId = null,
  onAnnotateCommit,
  vhsEnabled = false,
  vhsSpecies = 'other',
  onVhsCommit,
  cordEnabled = false,
  onCordCommit,
  onLevelMapAdd,
  cropGetterRef,
  syncView = null,
  syncSliceCount,
  onViewChange,
  onMeasureMm,
  onDistanceCommit,
  fill = false,
  sliceMarks,
  marks,
  markAuthor,
  onMarkFinish,
  lesions,
  lesionsLocked = false,
  footerStart,
  simple = false,
  viewStore,
}: {
  frames: DicomFramePreview[]
  loading?: boolean
  className?: string
  onActiveFrameChange?: (frame: DicomFramePreview, index: number) => void
  focusSopUid?: string | null
  /** Frame inside a multi-frame SOP to focus (ignored for single-frame files). */
  focusFrameIndex?: number | null
  focusRequestId?: number
  /** @deprecated Prefer `overlays` — kept for single-bbox callers. */
  aiOverlayBbox?: { x_min: number; y_min: number; x_max: number; y_max: number } | null
  aiOverlayStyle?: 'ai' | 'vet'
  aiOverlayLabel?: string | null
  /** P1.6 — multiple verified native bboxes for the active frame. */
  overlays?: {
    evidenceId: string
    label: string
    bbox: { x_min: number; y_min: number; x_max: number; y_max: number }
    style: 'ai' | 'vet'
    selected?: boolean
  }[]
  /** P1.7 — allow draw / move / resize bbox tool. */
  annotateEnabled?: boolean
  /** Finding choices shown under a new box (case findings + new finding types). */
  annotateLabelOptions?: AnnotateLabelOption[]
  selectedEvidenceId?: string | null
  onAnnotateCommit?: (payload: AnnotateCommitPayload) => void | Promise<void>
  /** VHS (vertebral heart score) tool for lateral thoracic radiographs. */
  vhsEnabled?: boolean
  vhsSpecies?: VhsSpecies
  /** "Add to report" for a finished VHS measurement; button hidden when absent. */
  onVhsCommit?: (result: VhsResult) => void
  /** Cord lesion length / L2 ratio tool for sagittal spinal MR. */
  cordEnabled?: boolean
  /** "Add to report" for a finished cord measurement, with where it was measured. */
  onCordCommit?: (result: CordCommit & { series?: string; slice?: number }) => void
  /** Level map tool (spine MR, same switch as cordEnabled): the slice with named levels → report figure. */
  onLevelMapAdd?: (item: FigureItem) => void
  /** Filled with a function returning the active slice + visible region (for report panels). */
  cropGetterRef?: { current: (() => FigureItem | null) | null }
  /** Issue #108 comparison: view to follow (slice by relative position, zoom/pan, W/L). */
  syncView?: ViewSyncState | null
  /** Slices in the whole study when only part is loaded: sync positions use the full range (#292). */
  syncSliceCount?: number
  /** Issue #108 comparison: reports user-driven view changes (not ones applied from syncView). */
  onViewChange?: (view: ViewSyncState) => void
  /** Issue #108 comparison: finished distance measurement in mm (null when uncalibrated). */
  onMeasureMm?: (mm: number | null) => void
  /** "Add to report" for a finished, calibrated distance; not offered when absent. */
  onDistanceCommit?: (d: DistanceCommit) => void
  /** Fill the parent's height (reading room) instead of a fixed-height stage. */
  fill?: boolean
  /** Slices with a finding mark: shown as notches on the slice bar; N / Shift+N jump between them. */
  sliceMarks?: SliceMark[]
  /** #347: kept measurements and arrows; those of the shown slice are drawn. */
  marks?: ViewerMark[]
  /** Who is reading: other readers' marks are drawn fainter. */
  markAuthor?: string | null
  /** A distance, angle, VHS, cord or arrow is finished: the caller keeps it. */
  onMarkFinish?: (mark: ViewerMarkInput) => void
  /** Lesions painted voxel by voxel (MR/CT); without `lesionsLocked` there is a brush to paint them. */
  lesions?: LesionPainter
  lesionsLocked?: boolean
  /** Reading room: shown at the start of the line under the image. */
  footerStart?: ReactNode
  /** Case result: image, slice bar and full screen only; the tools are on the imaging tab. */
  simple?: boolean
  /** #411: opens where this reader left the case, and remembers where they go. Keep it stable per case. */
  viewStore?: ViewStore
}) {
  const { t, locale } = useLocale()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  /** A slice without a SOP UID (a damaged file) cannot be found again: its marks are not kept. */
  const keepMark = (mark: ViewerMarkInput | null) => {
    if (mark?.sop_instance_uid) onMarkFinish?.(mark)
  }
  const viewportRef = useRef<HTMLDivElement>(null)
  /** The zoom/pan-transformed box around the image; its untransformed center is the image center. */
  const contentRef = useRef<HTMLDivElement>(null)
  const compareCanvasRef = useRef<HTMLCanvasElement>(null)
  const seriesGroups = useMemo(() => groupFramesBySeries(frames), [frames])
  const [seriesKey, setSeriesKey] = useState<string | null>(null)
  const activeSeries = useMemo(() => {
    if (!seriesGroups.length) return null
    return seriesGroups.find((s) => s.key === seriesKey) || seriesGroups[0]!
  }, [seriesGroups, seriesKey])
  const viewable = useMemo(
    () => (activeSeries?.frames || []).filter((f) => f.ok && f.pixels && f.rows && f.cols),
    [activeSeries],
  )
  const [compareSeriesKey, setCompareSeriesKey] = useState<string | null>(null)
  const compareSeries = useMemo(() => {
    if (!compareSeriesKey) return null
    return seriesGroups.find((s) => s.key === compareSeriesKey) || null
  }, [seriesGroups, compareSeriesKey])
  const compareViewable = useMemo(
    () => (compareSeries?.frames || []).filter((f) => f.ok && f.pixels && f.rows && f.cols),
    [compareSeries],
  )

  const [index, setIndex] = useState(0)
  const [tool, setTool] = useState<Tool>('wwwl')
  const [invert, setInvert] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [rotation, setRotation] = useState(0)
  const [flipH, setFlipH] = useState(false)
  const [flipV, setFlipV] = useState(false)
  const [wc, setWc] = useState(0)
  const [ww, setWw] = useState(400)
  const [fullscreen, setFullscreen] = useState(false)
  const [compare, setCompare] = useState(false)
  const [compareIndex, setCompareIndex] = useState(0)
  const [cine, setCine] = useState(false)
  const [cineFps, setCineFps] = useState(8)
  const [measurePts, setMeasurePts] = useState<LineSegment | null>(null)
  const [measureLabel, setMeasureLabel] = useState<string | null>(null)
  /** With the slice it was measured on: the line stays while the reader scrolls on. */
  const [measured, setMeasured] = useState<Omit<DistanceCommit, 'what'> | null>(null)
  const [angle, setAngle] = useState<AngleState>(ANGLE_IDLE)
  const anglePts = angle.points
  const [angleLabel, setAngleLabel] = useState<string | null>(null)
  const [roiPts, setRoiPts] = useState<LineSegment | null>(null)
  const [roiLabel, setRoiLabel] = useState<string | null>(null)
  const [vhsPts, setVhsPts] = useState<VhsPoint[]>([])
  const [vhsGuideOpen, setVhsGuideOpen] = useState(false)
  const [cordPts, setCordPts] = useState<VhsPoint[]>([])
  const [cordLevels, setCordLevels] = useState<[string, string]>(['', ''])
  const [levelPts, setLevelPts] = useState<VhsPoint[]>([])
  const [levelStart, setLevelStart] = useState('L7–S1')
  const [levelDir, setLevelDir] = useState<LevelDirection>('cranial')
  const [levelLesion, setLevelLesion] = useState<Set<string>>(() => new Set())
  // Report-figure arrows, kept per slice (SOP) so they follow the slice they were drawn on.
  const [arrows, setArrows] = useState<(FigureArrow & { sop: string })[]>([])
  const [arrowColor, setArrowColor] = useState<FigureArrowColor>('yellow')
  const [brush, setBrush] = useState<Brush>({ diameter: 8, erase: false })
  const stageRef = useRef<HTMLDivElement>(null)
  /** Pick the VHS tool; first explain it unless the user snoozed the guide. */
  const selectVhsTool = () => {
    setTool('vhs')
    if (shouldShowVhsGuide()) setVhsGuideOpen(true)
  }
  const dragRef = useRef<{ x: number; y: number; wc: number; ww: number; panX: number; panY: number; zoom: number } | null>(null)
  const wlPendingRef = useRef<{ wc: number; ww: number } | null>(null)
  const wlRafRef = useRef<number | null>(null)
  const flushWindowDrag = useCallback(() => {
    if (wlRafRef.current != null) {
      cancelAnimationFrame(wlRafRef.current)
      wlRafRef.current = null
    }
    const next = wlPendingRef.current
    wlPendingRef.current = null
    if (next) {
      setWc(next.wc)
      setWw(next.ww)
    }
  }, [])
  useEffect(
    () => () => {
      if (wlRafRef.current != null) cancelAnimationFrame(wlRafRef.current)
    },
    [],
  )
  const measureStartRef = useRef<{ x: number; y: number } | null>(null)
  const roiStartRef = useRef<{ x: number; y: number } | null>(null)
  const [draftAnnotate, setDraftAnnotate] = useState<DraftAnnotate | null>(null)
  const [annotateBusy, setAnnotateBusy] = useState(false)
  const [annotateError, setAnnotateError] = useState<string | null>(null)
  const annotateDragRef = useRef<null | {
    kind: 'draw' | 'edit'
    handle?: HitHandle
    startNative: { x: number; y: number }
    startBox?: NativeBBox
    evidenceId?: string
  }>(null)

  useEffect(() => {
    if (seriesGroups.length && (!seriesKey || !seriesGroups.some((s) => s.key === seriesKey))) {
      setSeriesKey(seriesGroups[0]!.key)
    }
  }, [seriesGroups, seriesKey])

  const safeIndex = Math.min(index, Math.max(0, viewable.length - 1))
  const frame = viewable[safeIndex]

  const lesionSlice = useMemo(
    () =>
      frame?.sopInstanceUid && frame.rows && frame.cols && canPaint(frame.modality)
        ? {
            sopInstanceUid: frame.sopInstanceUid,
            frameIndex: frame.frameIndex ?? 0,
            rows: frame.rows,
            columns: frame.cols,
            seriesUid: frame.seriesInstanceUid ?? '',
          }
        : null,
    [frame],
  )
  const paintEnabled = Boolean(lesions && !lesionsLocked && lesionSlice)
  const paintsElsewhere = Boolean(
    lesions?.draft.seriesUid != null &&
      lesions.draft.seriesUid !== lesionSlice?.seriesUid &&
      !viewable.some((f) => lesions.draft.slices.has(sliceKey(f.sopInstanceUid ?? '', f.frameIndex ?? 0))),
  )

  const markedSops = useMemo(() => new Set((sliceMarks ?? []).map((m) => m.sop)), [sliceMarks])
  const scrubberMarks = useMemo<ScrubberMark[]>(() => {
    if (!sliceMarks?.length) return []
    const at = new Map(viewable.map((f, i) => [f.sopInstanceUid, i]))
    const out: ScrubberMark[] = []
    for (const m of sliceMarks) {
      const i = at.get(m.sop)
      if (i != null) out.push({ index: i, label: m.label, tone: m.tone })
    }
    return out
  }, [sliceMarks, viewable])

  // The image fills the stage, so its size on screen follows the stage.
  const [stage, setStage] = useState<{ width: number; height: number } | null>(null)
  const hasImage = viewable.length > 0
  useEffect(() => {
    const el = stageRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect
      setStage({ width: Math.round(width), height: Math.round(height) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [hasImage, loading])

  // Slice a focus request wants after it switches series (the series reset below would zero it).
  const pendingIndexRef = useRef<number | null>(null)
  // #411: the view to open at; given up once the reader moves or a slice is asked for.
  const restoreRef = useRef<SavedView | null>(null)
  const restoredZoomRef = useRef<SavedView | null>(null)
  const restoredWindowRef = useRef<SavedView | null>(null)
  /** Only what the reader does is remembered, not the first slice shown while images load. */
  const movedRef = useRef(false)
  const onReaderInput = () => {
    movedRef.current = true
    restoreRef.current = null
    restoredWindowRef.current = null
  }
  useEffect(() => {
    movedRef.current = false
    restoredWindowRef.current = null
    restoreRef.current = viewStore?.load() ?? null
  }, [viewStore])
  /** Slice on screen at the last commit; lets a growing series keep the reader's place. */
  const shownRef = useRef<{ series: string; key: string } | null>(null)
  useEffect(() => {
    const prev = shownRef.current
    if (pendingIndexRef.current === null && prev && activeSeries && prev.series === activeSeries.key) {
      // More files of the same series were decoded (load more): stay on the same slice
      // and keep zoom, window and tools instead of jumping back to the first slice.
      const at = viewable.findIndex((f) => frameKey(f) === prev.key)
      if (at >= 0) {
        setIndex(at)
        return
      }
    }
    setIndex(pendingIndexRef.current ?? 0)
    pendingIndexRef.current = null
    const restored = restoredZoomRef.current
    restoredZoomRef.current = null
    setZoom(restored?.zoom ?? 1)
    setPan({ x: restored?.panX ?? 0, y: restored?.panY ?? 0 })
    setInvert(false)
    setRotation(0)
    setFlipH(false)
    setFlipV(false)
    setCine(false)
    setMeasurePts(null)
    setMeasureLabel(null)
    setMeasured(null)
    setAngle(ANGLE_IDLE)
    setAngleLabel(null)
    setRoiPts(null)
    setRoiLabel(null)
    // activeSeries/viewable derive from seriesKey + frames; listing them adds no extra runs.
  }, [seriesKey, frames, activeSeries, viewable])

  // Each focus request is applied once; until its slice is decoded it stays pending.
  const appliedFocusRef = useRef(0)
  useEffect(() => {
    if (!focusSopUid || !focusRequestId || appliedFocusRef.current === focusRequestId) return
    const wantFrame = focusFrameIndex ?? 0
    const isFocus = (f: DicomFramePreview) => f.sopInstanceUid === focusSopUid && (f.frameIndex ?? 0) === wantFrame
    const isFocusSop = (f: DicomFramePreview) => f.sopInstanceUid === focusSopUid
    for (const g of seriesGroups) {
      const idx = g.frames.findIndex(isFocusSop)
      if (idx >= 0) {
        const shown = g.frames.filter((f) => f.ok && f.pixels && f.rows && f.cols)
        const exact = shown.findIndex(isFocus)
        const viewIdx = exact >= 0 ? exact : shown.findIndex(isFocusSop)
        if (g.key !== activeSeries?.key) pendingIndexRef.current = viewIdx >= 0 ? viewIdx : null
        setSeriesKey(g.key)
        if (viewIdx >= 0) setIndex(viewIdx)
        setCine(false)
        appliedFocusRef.current = focusRequestId
        onReaderInput()
        break
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per focus request, not on series changes
  }, [focusSopUid, focusFrameIndex, focusRequestId, seriesGroups])

  useEffect(() => {
    const want = restoreRef.current
    if (!want) return
    for (const g of seriesGroups) {
      const shown = g.frames.filter((f) => f.ok && f.pixels && f.rows && f.cols)
      const at = shown.findIndex((f) => f.sopInstanceUid === want.sop && (f.frameIndex ?? 0) === want.frame)
      if (at < 0) continue
      restoreRef.current = null
      restoredWindowRef.current = want
      if (g.key !== seriesKey) {
        // The series reset runs once more after this change: it takes the slice and zoom from here.
        pendingIndexRef.current = at
        restoredZoomRef.current = want
        setSeriesKey(g.key)
      }
      setIndex(at)
      setZoom(want.zoom)
      setPan({ x: want.panX, y: want.panY })
      setWc(want.wc)
      setWw(want.ww)
      return
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per case, when its images arrive
  }, [viewStore, seriesGroups])

  // Declared after the reset/focus effects so they still see the previous commit's slice.
  useEffect(() => {
    shownRef.current = frame && activeSeries ? { series: activeSeries.key, key: frameKey(frame) } : null
  }, [frame, activeSeries])

  // W/L that a sync just applied: a slice change must not reset it to the auto window.
  const syncWindowRef = useRef<{ wc: number; ww: number } | null>(null)
  // Last view applied from syncView, so following the other panel is not echoed back.
  const appliedSyncRef = useRef<{ view: ViewSyncState; index: number } | null>(null)

  useEffect(() => {
    if (!frame) return
    const synced = syncWindowRef.current
    syncWindowRef.current = null
    const restored = restoredWindowRef.current?.sop === frame.sopInstanceUid ? restoredWindowRef.current : null
    if (restored) restoredWindowRef.current = null
    const kept = synced ?? restored
    const aw = kept ? { center: kept.wc, width: kept.ww } : autoWindow(frame)
    setWc(aw.center)
    setWw(aw.width)
  }, [frame?.fileName, frame?.sopInstanceUid])

  useEffect(() => {
    if (!syncView || !viewable.length) return
    // Position over the whole study; a slice not loaded yet stays on the last loaded one.
    const nextIndex = Math.min(indexFor(syncView.position, Math.max(syncSliceCount ?? 0, viewable.length)), viewable.length - 1)
    appliedSyncRef.current = { view: syncView, index: nextIndex }
    if (nextIndex !== safeIndex) syncWindowRef.current = { wc: syncView.wc, ww: syncView.ww }
    setIndex(nextIndex)
    setZoom(syncView.zoom)
    setPan({ x: syncView.panX, y: syncView.panY })
    setWc(syncView.wc)
    setWw(syncView.ww)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new syncView triggers this
  }, [syncView, viewable.length])

  useEffect(() => {
    if (!onViewChange || !frame) return
    const view: ViewSyncState = {
      position: positionOf(safeIndex, Math.max(syncSliceCount ?? 0, viewable.length)),
      zoom,
      panX: pan.x,
      panY: pan.y,
      wc,
      ww,
    }
    const applied = appliedSyncRef.current
    if (
      applied &&
      applied.index === safeIndex &&
      sameView({ ...applied.view, position: view.position }, view)
    ) {
      return
    }
    appliedSyncRef.current = null
    onViewChange(view)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- emit on view changes only
  }, [safeIndex, viewable.length, zoom, pan.x, pan.y, wc, ww])

  useEffect(() => {
    if (!viewStore || !movedRef.current || !frame?.sopInstanceUid) return
    viewStore.save({ sop: frame.sopInstanceUid, frame: frame.frameIndex ?? 0, zoom, panX: pan.x, panY: pan.y, wc, ww })
  }, [viewStore, frame, zoom, pan.x, pan.y, wc, ww])

  useEffect(() => {
    if (!frame) return
    onActiveFrameChange?.(frame, safeIndex)
  }, [frame, safeIndex, onActiveFrameChange])

  const evidenceBoxes = useMemo<EvidenceBox[]>(() => {
    if (overlays?.length) return overlays
    if (!aiOverlayBbox) return []
    const label = aiOverlayLabel?.trim() || (aiOverlayStyle === 'vet' ? 'Vet' : 'AI')
    return [{ evidenceId: 'legacy', label, bbox: aiOverlayBbox, style: aiOverlayStyle, selected: true }]
  }, [overlays, aiOverlayBbox, aiOverlayStyle, aiOverlayLabel])

  const paint = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas || !frame) return
    renderFrameToCanvas(canvas, frame, { windowCenter: wc, windowWidth: ww, invert })
  }, [frame, wc, ww, invert])

  useEffect(() => {
    paint()
  }, [paint])

  const comparePool = compareViewable.length ? compareViewable : viewable
  const compareFrame = comparePool[Math.min(compareIndex, Math.max(0, comparePool.length - 1))]
  useEffect(() => {
    const canvas = compareCanvasRef.current
    if (!compare || !canvas || !compareFrame) return
    renderFrameToCanvas(canvas, compareFrame, { windowCenter: wc, windowWidth: ww, invert })
  }, [compare, compareFrame, wc, ww, invert])

  useEffect(() => {
    if (!cine || viewable.length < 2) return
    const ms = Math.max(40, Math.round(1000 / cineFps))
    const id = window.setInterval(() => {
      setIndex((i) => (i + 1) % viewable.length)
    }, ms)
    return () => window.clearInterval(id)
  }, [cine, cineFps, viewable.length])

  useEffect(() => {
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])

  const toggleFullscreen = async () => {
    const el = viewportRef.current
    if (!el) return
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await el.requestFullscreen()
    } catch {
      /* ignore */
    }
  }

  const goSlice = useCallback(
    (delta: number) => {
      setIndex((i) => Math.max(0, Math.min(viewable.length - 1, i + delta)))
    },
    [viewable.length],
  )

  const onWheel = (e: WheelEvent) => {
    if (simple && !fullscreen) return // the page scrolls
    e.preventDefault()
    if (!viewable.length) return
    if (e.ctrlKey || e.metaKey) {
      setZoom((z) => Math.min(8, Math.max(0.25, z * (e.deltaY > 0 ? 0.9 : 1.1))))
      return
    }
    goSlice(e.deltaY > 0 ? 1 : -1)
  }

  const canvasLocalPoint = (e: PointerEvent) => {
    const canvas = canvasRef.current
    const vp = viewportRef.current
    if (!canvas || !frame?.cols || !frame.rows) return { x: 0, y: 0 }
    // Prefer explicit inverse when annotate / non-zero view transform; else AABB map.
    // Never fall back to AABB under rotation/flip — that maps the wrong pixels.
    try {
      assertAnnotateViewAllowed({
        panX: pan.x,
        panY: pan.y,
        zoom,
        rotationDeg: rotation,
        flipH,
        flipV,
      })
      if (vp && (tool === 'annotate' || rotation !== 0 || flipH || flipV || zoom !== 1 || pan.x || pan.y)) {
        const origin = imageOriginClient(contentRef.current) ?? centerOf(vp.getBoundingClientRect())
        return clientToNativePixel(e.clientX, e.clientY, {
          originClientX: origin.x,
          originClientY: origin.y,
          contentWidth: canvas.offsetWidth || frame.cols,
          contentHeight: canvas.offsetHeight || frame.rows,
          cols: frame.cols,
          rows: frame.rows,
          panX: pan.x,
          panY: pan.y,
          zoom,
          rotationDeg: rotation,
          flipH,
          flipV,
        })
      }
    } catch {
      if (rotation !== 0 || flipH || flipV) {
        return { x: Number.NaN, y: Number.NaN }
      }
    }
    const rect = canvas.getBoundingClientRect()
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * frame.cols
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * frame.rows
    return { x, y }
  }

  const onPointerDown = (e: PointerEvent) => {
    // The slice arrows lie on the image: pressing one is not a point of a measurement.
    if ((e.target as HTMLElement).closest?.('button')) return
    ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
    if (tool === 'annotate' && annotateEnabled && frame?.cols && frame.rows) {
      setAnnotateError(null)
      try {
        assertAnnotateViewAllowed({
          panX: pan.x,
          panY: pan.y,
          zoom,
          rotationDeg: rotation,
          flipH,
          flipV,
        })
      } catch (err) {
        setAnnotateError(err instanceof Error ? err.message : t('dicom.viewer.annotateViewBlocked'))
        return
      }
      const pt = canvasLocalPoint(e)
      const selected = overlays?.find((o) => o.evidenceId === selectedEvidenceId)
      const handle = selected ? hitTestBBox(pt.x, pt.y, selected.bbox, Math.max(6, (frame.cols || 512) / 64)) : null
      if (selected && handle) {
        annotateDragRef.current = {
          kind: 'edit',
          handle,
          startNative: pt,
          startBox: { ...selected.bbox },
          evidenceId: selected.evidenceId,
        }
        setDraftAnnotate({ mode: 'edit', evidenceId: selected.evidenceId, box: { ...selected.bbox } })
        return
      }
      annotateDragRef.current = { kind: 'draw', startNative: pt }
      setDraftAnnotate({
        mode: 'create',
        box: { x_min: pt.x, y_min: pt.y, x_max: pt.x, y_max: pt.y },
      })
      return
    }
    if (tool === 'vhs') {
      const pt = canvasLocalPoint(e)
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return
      const next = vhsPts.length >= VHS_POINT_COUNT ? [pt] : [...vhsPts, pt]
      setVhsPts(next)
      const kept = frame && onMarkFinish ? vhsMark(markSlice(frame), next, vhsSpecies, frame.pixelSpacingMm) : null
      keepMark(kept)
      return
    }
    if (tool === 'levels') {
      const pt = canvasLocalPoint(e)
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return
      setLevelPts((prev) => (prev.length >= 30 ? prev : [...prev, pt]))
      return
    }
    if (tool === 'arrows') {
      const pt = canvasLocalPoint(e)
      const sop = frame?.sopInstanceUid
      if (!sop || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return
      if (arrows.filter((a) => a.sop === sop).length >= MAX_FIGURE_ARROWS) return
      setArrows((prev) => [...prev, { sop, x: pt.x, y: pt.y, color: arrowColor }])
      if (frame) keepMark(arrowMark(markSlice(frame), pt, arrowColor))
      return
    }
    if (tool === 'cord') {
      const pt = canvasLocalPoint(e)
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return
      const next = cordPts.length >= CORD_POINT_COUNT ? [pt] : [...cordPts, pt]
      setCordPts(next)
      const kept = frame && onMarkFinish ? cordMark(markSlice(frame), next, frame.pixelSpacingMm) : null
      keepMark(kept)
      return
    }
    if (tool === 'measure') {
      const pt = canvasLocalPoint(e)
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return
      measureStartRef.current = pt
      setMeasurePts({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y })
      setMeasureLabel(null)
      setMeasured(null)
      return
    }
    if (tool === 'roi') {
      const pt = canvasLocalPoint(e)
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return
      roiStartRef.current = pt
      setRoiPts({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y })
      setRoiLabel(null)
      return
    }
    if (tool === 'angle') {
      const pt = canvasLocalPoint(e)
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return
      const next = angleClick(angle, pt)
      setAngle(next)
      const deg = angleDegrees(next)
      setAngleLabel(deg == null ? null : `${deg.toFixed(1)}°`)
      const p = next.points
      if (frame && p?.c && next.placed === 3) {
        const kept = angleMark(markSlice(frame), p.a, p.b, p.c, deg)
        keepMark(kept)
      }
      return
    }
    dragRef.current = { x: e.clientX, y: e.clientY, wc, ww, panX: pan.x, panY: pan.y, zoom }
  }

  const onPointerMove = (e: PointerEvent) => {
    if (tool === 'annotate' && annotateDragRef.current && frame?.cols && frame.rows) {
      const pt = canvasLocalPoint(e)
      const drag = annotateDragRef.current
      if (drag.kind === 'draw') {
        const box = clampBBoxToImage(normalizeBBox(drag.startNative, pt), frame.cols, frame.rows)
        setDraftAnnotate({ mode: 'create', box })
      } else if (drag.kind === 'edit' && drag.startBox && drag.handle) {
        const dx = pt.x - drag.startNative.x
        const dy = pt.y - drag.startNative.y
        const box = clampBBoxToImage(
          applyHandleDrag(drag.startBox, drag.handle, dx, dy),
          frame.cols,
          frame.rows,
        )
        setDraftAnnotate({ mode: 'edit', evidenceId: drag.evidenceId, box })
      }
      return
    }
    if (tool === 'measure' && measureStartRef.current) {
      const pt = canvasLocalPoint(e)
      setMeasurePts({
        x0: measureStartRef.current.x,
        y0: measureStartRef.current.y,
        x1: pt.x,
        y1: pt.y,
      })
      return
    }
    if (tool === 'roi' && roiStartRef.current) {
      const pt = canvasLocalPoint(e)
      setRoiPts({
        x0: roiStartRef.current.x,
        y0: roiStartRef.current.y,
        x1: pt.x,
        y1: pt.y,
      })
      return
    }
    if (tool === 'angle' && (angle.placed === 1 || angle.placed === 2)) {
      setAngle(angleMove(angle, canvasLocalPoint(e)))
      return
    }
    const d = dragRef.current
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (tool === 'wwwl') {
      // At most one repaint per frame: keep the latest values and apply them on the next animation frame.
      wlPendingRef.current = { wc: d.wc - dy * 2, ww: Math.max(1, d.ww + dx * 2) }
      if (wlRafRef.current == null) wlRafRef.current = requestAnimationFrame(flushWindowDrag)
    } else if (tool === 'pan') {
      setPan({ x: d.panX + dx, y: d.panY + dy })
    } else if (tool === 'zoom') {
      setZoom(Math.min(8, Math.max(0.25, d.zoom * (1 - dy * 0.01))))
    }
  }

  const onPointerUp = () => {
    flushWindowDrag()
    if (tool === 'annotate') {
      annotateDragRef.current = null
      return
    }
    if (tool === 'measure' && measureStartRef.current && measurePts && frame) {
      const dx = measurePts.x1 - measurePts.x0
      const dy = measurePts.y1 - measurePts.y0
      const { text, mm } = formatDistance(dx, dy, frame.pixelSpacingMm, t('dicomViewer.uncalibrated'))
      setMeasureLabel(text)
      setMeasured(mm ? { mm, series: frame.seriesDescription, slice: frame.instanceNumber } : null)
      onMeasureMm?.(mm)
      const kept = distanceMark(
        markSlice(frame),
        { x: measurePts.x0, y: measurePts.y0 },
        { x: measurePts.x1, y: measurePts.y1 },
        mm,
        text,
      )
      keepMark(kept)
    }
    if (tool === 'roi' && roiPts && frame) {
      const stats = roiStats(frame, roiPts.x0, roiPts.y0, roiPts.x1, roiPts.y1)
      if (stats) {
        const unit = frame.pixelSpacingMm ? '' : t('dicomViewer.uncalibrated')
        setRoiLabel(`ROI μ=${stats.mean.toFixed(1)} min=${stats.min.toFixed(1)} max=${stats.max.toFixed(1)} n=${stats.count}${unit}`)
      }
    }
    measureStartRef.current = null
    roiStartRef.current = null
    dragRef.current = null
  }

  const commitAnnotate = async (label?: AnnotateLabelChoice) => {
    if (!draftAnnotate || !frame?.cols || !frame.rows || !onAnnotateCommit) return
    if (!bboxValidForSave(draftAnnotate.box, frame.cols, frame.rows)) {
      setAnnotateError(t('dicom.viewer.annotateTooSmall'))
      return
    }
    setAnnotateBusy(true)
    setAnnotateError(null)
    try {
      await onAnnotateCommit({
        mode: draftAnnotate.mode,
        bbox: draftAnnotate.box,
        evidenceId: draftAnnotate.evidenceId,
        sopInstanceUid: frame.sopInstanceUid,
        frameIndex: frame.frameIndex ?? 0,
        label,
      })
      setDraftAnnotate(null)
    } catch (err) {
      setAnnotateError(err instanceof Error ? err.message : t('dicom.viewer.annotateSaveFailed'))
    } finally {
      setAnnotateBusy(false)
    }
  }

  const resetView = () => {
    if (!frame) return
    const aw = autoWindow(frame)
    setWc(aw.center)
    setWw(aw.width)
    setZoom(1)
    setPan({ x: 0, y: 0 })
    setInvert(false)
    setRotation(0)
    setFlipH(false)
    setFlipV(false)
    setMeasurePts(null)
    setMeasureLabel(null)
    setMeasured(null)
    setAngle(ANGLE_IDLE)
    setAngleLabel(null)
    setRoiPts(null)
    setRoiLabel(null)
    setVhsPts([])
    setCordPts([])
    setLevelPts([])
    setLevelLesion(new Set())
    setArrows([])
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (!viewable.length) return
    if (tool === 'paint' && paintEnabled && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      if (!lesions?.saving) lesions?.undo()
      return
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault()
      goSlice(-1)
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault()
      goSlice(1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      setIndex(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      setIndex(viewable.length - 1)
    } else if (e.key === ' ') {
      e.preventDefault()
      setCine((v) => !v)
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault()
      resetView()
    } else if (e.key === 'i' || e.key === 'I') {
      e.preventDefault()
      setInvert((v) => !v)
    } else if (e.key === 'w' || e.key === 'W') setTool('wwwl')
    else if (e.key === 'p' || e.key === 'P') setTool('pan')
    else if (e.key === 'z' || e.key === 'Z') setTool('zoom')
    else if (e.key === 'm' || e.key === 'M') setTool('measure')
    else if (e.key === 'a' || e.key === 'A') setTool('angle')
    else if (e.key === 'o' || e.key === 'O') setTool('roi')
    else if ((e.key === 'b' || e.key === 'B') && annotateEnabled) setTool('annotate')
    else if ((e.key === 'v' || e.key === 'V') && paintEnabled) setTool('paint')
    else if ((e.key === 'h' || e.key === 'H') && vhsEnabled) selectVhsTool()
    else if ((e.key === 'l' || e.key === 'L') && cordEnabled) setTool('cord')
    else if ((e.key === 'k' || e.key === 'K') && cordEnabled) setTool('levels')
    else if ((e.key === 'y' || e.key === 'Y') && cordEnabled) setTool('arrows')
    else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault()
      void toggleFullscreen()
    } else if (e.key === 'c' || e.key === 'C') setCompare((v) => !v)
    else if ((e.key === 'n' || e.key === 'N') && markedSops.size) {
      e.preventDefault()
      const next = nextMarkedIndex(viewable.map((f) => f.sopInstanceUid), safeIndex, markedSops, e.shiftKey ? -1 : 1)
      if (next != null) {
        setCine(false)
        setIndex(next)
      }
    }
  }

  const applyPreset = (id: string) => {
    if (!frame) return
    if (id === 'auto') {
      const aw = autoWindow(frame)
      setWc(aw.center)
      setWw(aw.width)
      return
    }
    const p = presetsFor(frame).find((x) => x.id === id)
    if (p) {
      setWc(p.wc)
      setWw(p.ww)
    }
  }

  const transformStyle = {
    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg) scaleX(${flipH ? -1 : 1}) scaleY(${flipV ? -1 : 1})`,
    transformOrigin: 'center center' as const,
  }

  // Frames that already decoded are shown while the rest still load.
  if (loading && !frames.length) {
    return (
      <div
        className={`flex min-h-[420px] items-center justify-center rounded-xl border border-[#12233a] bg-[#071B30] text-sm text-slate-300 ${className}`}
      >
        {t('viewer.loadingSeries')}
      </div>
    )
  }

  if (!frames.length) return null

  if (!viewable.length) {
    const err = frames.find((f) => f.error)?.error
    return (
      <div className={`rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 ${className}`}>
        <div className="flex items-start gap-2">
          <ImageOff className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">{t('viewer.noPixelsTitle')}</p>
            <p className="mt-1 text-xs">
              {t('viewer.noPixelsBody')}
              {err ? ` (${previewErrorText(err, locale)})` : ''}
            </p>
          </div>
        </div>
      </div>
    )
  }

  const stageArea = stage
    ? {
        width: (compare ? stage.width / 2 : stage.width) - 8,
        height: fill || fullscreen ? stage.height - 8 : Math.min(window.innerHeight * 0.58, 600),
      }
    : null
  const imageSize =
    stageArea && frame?.cols && frame.rows ? fitImage({ cols: frame.cols, rows: frame.rows }, stageArea, rotation) : null
  // The series picker and the slider of the second image need a little of the height.
  const compareSize =
    stageArea && compareFrame?.cols && compareFrame.rows
      ? fitImage({ cols: compareFrame.cols, rows: compareFrame.rows }, { ...stageArea, height: stageArea.height - 72 })
      : null
  const statusBits = [measureLabel, angleLabel, roiLabel].filter(Boolean).join(' · ')
  const vhsResult = vhsEnabled ? computeVhs(vhsPts, vhsSpecies, frame?.pixelSpacingMm) : null
  const cordResult = cordEnabled ? computeCordLesion(cordPts, frame?.pixelSpacingMm) : null
  const levelList = cordEnabled ? buildLevelItems(levelPts, levelStart, levelDir) : []

  /** Part of the slice currently on screen, in native pixels (null = whole slice or unknown). */
  const visibleCrop = (): FigureCrop | null => {
    const canvas = canvasRef.current
    const stage = stageRef.current
    if (!canvas || !stage || !frame?.cols || !frame.rows || rotation || flipH || flipV) return null
    const c = canvas.getBoundingClientRect()
    const v = stage.getBoundingClientRect()
    const left = Math.max(c.left, v.left)
    const right = Math.min(c.right, v.right)
    const top = Math.max(c.top, v.top)
    const bottom = Math.min(c.bottom, v.bottom)
    if (right <= left || bottom <= top || c.width < 1 || c.height < 1) return null
    const crop = {
      x_min: Math.max(0, Math.floor(((left - c.left) / c.width) * frame.cols)),
      y_min: Math.max(0, Math.floor(((top - c.top) / c.height) * frame.rows)),
      x_max: Math.min(frame.cols, Math.ceil(((right - c.left) / c.width) * frame.cols)),
      y_max: Math.min(frame.rows, Math.ceil(((bottom - c.top) / c.height) * frame.rows)),
    }
    const whole = crop.x_min <= 1 && crop.y_min <= 1 && crop.x_max >= frame.cols - 1 && crop.y_max >= frame.rows - 1
    return whole ? null : crop
  }
  const sliceArrows: FigureArrow[] = arrows
    .filter((a) => a.sop === frame?.sopInstanceUid)
    .map(({ x, y, color }) => ({ x, y, color }))
  const currentItem = (): FigureItem | null =>
    frame?.sopInstanceUid
      ? { sop_instance_uid: frame.sopInstanceUid, frame_index: frame.frameIndex ?? null, crop: visibleCrop(), arrows: sliceArrows }
      : null
  if (cropGetterRef) cropGetterRef.current = currentItem

  const toolStatus = [statusBits, !frame.pixelSpacingMm && (tool === 'measure' || tool === 'angle') ? t('viewer.noSpacing') : ''].filter(Boolean).join(' · ')
  const toolbar = (
    <ViewerToolbar
      tool={tool}
      onTool={setTool}
      annotateEnabled={annotateEnabled}
      vhsEnabled={vhsEnabled}
      onSelectVhs={selectVhsTool}
      cordEnabled={cordEnabled}
      paintEnabled={paintEnabled}
      invert={invert}
      onToggleInvert={() => setInvert((v) => !v)}
      onRotate={() => setRotation((r) => (r + 90) % 360)}
      flipH={flipH}
      onToggleFlipH={() => setFlipH((v) => !v)}
      flipV={flipV}
      onToggleFlipV={() => setFlipV((v) => !v)}
      onReset={resetView}
      cine={cine}
      onToggleCine={() => setCine((v) => !v)}
      cineFps={cineFps}
      onCineFps={setCineFps}
      compare={compare}
      onToggleCompare={() => {
        setCompare((v) => !v)
        if (!compare && seriesGroups.length > 1) {
          const other = seriesGroups.find((s) => s.key !== activeSeries?.key)
          setCompareSeriesKey(other?.key || null)
        }
      }}
      fullscreen={fullscreen}
      onToggleFullscreen={() => void toggleFullscreen()}
      presets={presetsFor(frame)}
      onPreset={applyPreset}
      status={toolStatus}
      rail={fill}
    />
  )

  return (
    <>
    <div
      className={`flex flex-col ${fill ? '' : 'rounded-xl border'} overflow-hidden border-[#12233a] bg-[#071B30] shadow-soft ${fullscreen || fill ? 'h-full' : ''} ${className}`}
      tabIndex={0}
      ref={viewportRef}
      onKeyDown={onKeyDown}
      onKeyDownCapture={onReaderInput}
      onPointerDownCapture={onReaderInput}
      onWheelCapture={onReaderInput}
      role="application"
      aria-label={t('dicomViewer.ariaLabel')}
    >
      {seriesGroups.length > 1 && (
        <SeriesStrip groups={seriesGroups} activeKey={activeSeries?.key} onSelect={setSeriesKey} />
      )}

      {fill || simple ? null : toolbar}

      {vhsEnabled && (tool === 'vhs' || vhsPts.length > 0) && (
        <VhsStatusBar
          result={vhsResult}
          pointCount={vhsPts.length}
          onHelp={() => setVhsGuideOpen(true)}
          onUndo={() => setVhsPts((p) => p.slice(0, -1))}
          onClear={() => setVhsPts([])}
          onCommit={onVhsCommit}
        />
      )}

      {lesions && paintEnabled && (tool === 'paint' || lesions.draft.slices.size > 0) && (
        <LesionStatusBar
          painter={lesions}
          brush={brush}
          onBrush={(next) => {
            setBrush(next)
            setTool('paint')
          }}
          otherSeries={paintsElsewhere}
        />
      )}

      {onDistanceCommit && measured ? (
        <DistanceStatusBar
          measured={measured}
          onCommit={(what) => onDistanceCommit({ ...measured, what })}
        />
      ) : null}

      {cordEnabled && (tool === 'levels' || levelPts.length > 0) && (
        <LevelStatusBar
          items={levelList}
          pointCount={levelPts.length}
          start={levelStart}
          direction={levelDir}
          lesion={levelLesion}
          onStart={setLevelStart}
          onDirection={setLevelDir}
          onToggle={(label) =>
            setLevelLesion((prev) => {
              const next = new Set(prev)
              if (next.has(label)) next.delete(label)
              else next.add(label)
              return next
            })
          }
          onUndo={() => setLevelPts((p) => p.slice(0, -1))}
          onClear={() => {
            setLevelPts([])
            setLevelLesion(new Set())
          }}
          onCommit={
            onLevelMapAdd
              ? () => {
                  const item = currentItem()
                  if (item) onLevelMapAdd({ ...item, marks: levelMarks(levelList, levelLesion) })
                }
              : undefined
          }
        />
      )}

      {cordEnabled && (tool === 'arrows' || sliceArrows.length > 0) && (
        <ArrowStatusBar
          count={sliceArrows.length}
          max={MAX_FIGURE_ARROWS}
          color={arrowColor}
          onColor={setArrowColor}
          onUndo={() =>
            setArrows((prev) => {
              const i = prev.map((a) => a.sop).lastIndexOf(frame?.sopInstanceUid ?? '')
              return i < 0 ? prev : prev.filter((_, j) => j !== i)
            })
          }
          onClear={() => setArrows((prev) => prev.filter((a) => a.sop !== frame?.sopInstanceUid))}
        />
      )}

      {cordEnabled && (tool === 'cord' || cordPts.length > 0) && (
        <CordStatusBar
          result={cordResult}
          pointCount={cordPts.length}
          cranialLevel={cordLevels[0]}
          caudalLevel={cordLevels[1]}
          onLevels={(a, b) => setCordLevels([a, b])}
          onUndo={() => setCordPts((p) => p.slice(0, -1))}
          onClear={() => setCordPts([])}
          onCommit={
            onCordCommit
              ? (r) => onCordCommit({ ...r, series: frame?.seriesDescription, slice: frame?.instanceNumber })
              : undefined
          }
        />
      )}

      <div className="flex min-h-0 flex-1">
      {fill && !simple ? toolbar : null}
      <div
        ref={stageRef}
        data-testid="viewer-stage"
        className={`relative flex ${fill ? 'min-h-0' : 'min-h-[min(62vh,640px)]'} min-w-0 flex-1 cursor-crosshair items-center justify-center overflow-hidden bg-black select-none ${compare ? 'gap-1' : ''}`}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClick={() => viewportRef.current?.focus()}
      >
        <div ref={contentRef} className={`relative flex items-center justify-center ${compare ? 'w-1/2' : 'w-full'}`} style={transformStyle}>
          {/* Wrapper hugs the canvas so the SVG layer (measure/angle/ROI/bbox draft/VHS) is drawn in
              exactly the canvas box. Spanning the wider container stretched it horizontally and
              drew marks away from where the user clicked on narrow/portrait images. */}
          <div className="relative inline-block max-w-full shrink-0 leading-[0]">
          <canvas
            ref={canvasRef}
            className={imageSize ? 'block' : 'block max-h-[min(58vh,600px)] max-w-full'}
            style={imageSize ?? undefined}
          />
          {lesions && lesionSlice ? (
            <LesionLayer
              slice={lesionSlice}
              masks={lesions.masks}
              draft={lesions.draft}
              mySubject={markAuthor}
              tool={tool === 'paint' && paintEnabled && !paintsElsewhere && !lesions.saving ? brush : null}
              toNative={canvasLocalPoint}
              onStroke={lesions.paint}
            />
          ) : null}
          {frame?.cols && frame.rows ? <EvidenceLayer cols={frame.cols} rows={frame.rows} boxes={evidenceBoxes} /> : null}
          {frame?.cols && frame.rows && marks?.length ? (
            <SavedMarksLayer cols={frame.cols} rows={frame.rows} marks={marksOnSlice(marks, markSlice(frame))} mySubject={markAuthor} />
          ) : null}
          {frame?.cols && frame.rows && (
            <MeasurementLayer
              cols={frame.cols}
              rows={frame.rows}
              // The line belongs to the slice it was drawn on; another slice would show a false place.
              measure={measured && measured.slice !== frame?.instanceNumber ? null : measurePts}
              angle={anglePts}
              roi={roiPts}
              vhsPoints={vhsPts}
              cordPoints={cordPts}
              levelItems={levelList}
              levelLesion={levelLesion}
              arrows={sliceArrows}
              draft={draftAnnotate}
            />
          )}
          </div>
        </div>
        {compare && (
          <ComparePanel
            ref={compareCanvasRef}
            groups={seriesGroups}
            compareSeriesKey={compareSeriesKey}
            onCompareSeries={(key) => {
              setCompareSeriesKey(key)
              setCompareIndex(0)
            }}
            poolSize={comparePool.length}
            compareIndex={compareIndex}
            onCompareIndex={setCompareIndex}
            size={compareSize}
          />
        )}

        <FrameInfoOverlay frame={frame} index={safeIndex} total={viewable.length} />
        {(draftAnnotate || annotateError) && annotateEnabled ? (
          <AnnotatePanel
            mode={draftAnnotate?.mode ?? null}
            error={annotateError}
            busy={annotateBusy}
            options={annotateLabelOptions}
            onSave={(label) => void commitAnnotate(label)}
            onCancel={() => {
              setDraftAnnotate(null)
              setAnnotateError(null)
            }}
          />
        ) : null}

        {viewable.length > 1 && (
          <>
            <button
              type="button"
              title={t('viewer.prevSlice')}
              aria-label={t('viewer.prevSlice')}
              className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-[#071B30]/85 p-2 text-white ring-1 ring-white/15 hover:bg-[#0D827B]"
              onClick={() => goSlice(-1)}
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              title={t('viewer.nextSlice')}
              aria-label={t('viewer.nextSlice')}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-[#071B30]/85 p-2 text-white ring-1 ring-white/15 hover:bg-[#0D827B]"
              onClick={() => goSlice(1)}
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        )}
      </div>
      {scrubberMarks.length || fill ? (
        <SliceScrubber
          total={viewable.length}
          index={safeIndex}
          marks={scrubberMarks}
          onSelect={(i) => {
            setCine(false)
            setIndex(i)
          }}
          title={(m) => t('viewer.sliceMark', { label: m.label, kind: t(`viewer.sliceMarkKind.${m.tone}`), n: m.index + 1 })}
        />
      ) : null}
      </div>

      {simple ? (
        <div className="flex items-center justify-between gap-3 bg-[#0b1727] px-3 py-1.5">
          <span className="text-xs tabular-nums text-slate-300">{t('viewer.sliceOf', { n: safeIndex + 1, total: viewable.length })}</span>
          <ToolButton title={t('viewer.fullscreen')} onClick={() => void toggleFullscreen()}>
            {fullscreen ? <Minimize2 className="h-4 w-4" aria-hidden /> : <Maximize2 className="h-4 w-4" aria-hidden />} {t('viewer.fullscreen')}
          </ToolButton>
        </div>
      ) : (
        <ViewerFooter
          viewable={viewable}
          index={safeIndex}
          frame={frame}
          wc={wc}
          ww={ww}
          onStep={goSlice}
          onSelect={(i) => {
            setCine(false)
            setIndex(i)
          }}
          onWc={setWc}
          onWw={setWw}
          compact={fill}
          start={footerStart}
          status={toolStatus}
        />
      )}
    </div>
    {vhsEnabled ? <VhsGuideModal open={vhsGuideOpen} onClose={() => setVhsGuideOpen(false)} /> : null}
    </>
  )
}

function centerOf(r: DOMRect): { x: number; y: number } {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}

/**
 * Screen point of the image center before zoom/pan, read from the content box's layout offsets
 * (unaffected by CSS transforms). The whole viewer's center is not it: the toolbar above and
 * the slider below have different heights, which shifted every drawn box vertically.
 */
function imageOriginClient(content: HTMLDivElement | null): { x: number; y: number } | null {
  const stage = content?.offsetParent
  if (!content || !(stage instanceof HTMLElement)) return null
  const r = stage.getBoundingClientRect()
  return {
    x: r.left + stage.clientLeft + content.offsetLeft + content.offsetWidth / 2,
    y: r.top + stage.clientTop + content.offsetTop + content.offsetHeight / 2,
  }
}

