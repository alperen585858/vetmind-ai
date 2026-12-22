import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type WheelEvent } from 'react'
import type { LesionMask } from '../../api/lesionMasks'
import { brush, decodeRuns, encodeRuns, sliceKey, type LesionDraft, type SliceRef } from '../../lib/lesionMask'

export type Brush = { diameter: number; erase: boolean }

/** Pink is used by no other mark on the image. */
const COLOR = [244, 114, 182] as const
const PAINTING = 150
const MINE = 105
const OTHERS = 60

function fill(image: ImageData, bitmap: Uint8Array, alpha: number) {
  for (let i = 0; i < bitmap.length; i++) {
    if (!bitmap[i]) continue
    image.data.set(COLOR, i * 4)
    image.data[i * 4 + 3] = Math.max(image.data[i * 4 + 3]!, alpha)
  }
}

/**
 * Painted voxels of the shown slice, one canvas pixel per voxel, over the image; with `tool` the
 * pointer paints. A stroke is reported once, when it ends, for the slice it was drawn on.
 */
export function LesionLayer({
  slice,
  masks,
  draft,
  mySubject,
  tool,
  toNative,
  onStroke,
}: {
  slice: SliceRef
  masks: LesionMask[]
  draft: LesionDraft
  mySubject?: string | null
  /** The brush, or null while another tool is in use. */
  tool: Brush | null
  toNative: (e: PointerEvent) => { x: number; y: number }
  onStroke: (slice: SliceRef, runs: number[]) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stroke = useRef<{ slice: SliceRef; bitmap: Uint8Array; last: { x: number; y: number } } | null>(null)
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)
  const { rows, columns } = slice
  const key = sliceKey(slice.sopInstanceUid, slice.frameIndex)
  const drawn = draft.slices.get(key)?.runs

  const draw = useCallback(() => {
    const ctx = canvasRef.current?.getContext('2d')
    if (!ctx) return
    const image = ctx.createImageData(columns, rows)
    for (const mask of masks) {
      // The kept version of the lesion being corrected would hide what was erased.
      if (mask.mask_id === draft.maskId) continue
      const runs = mask.slices.find((s) => sliceKey(s.sop_instance_uid, s.frame_index) === key)?.runs
      if (runs) fill(image, decodeRuns(runs, rows * columns), !mySubject || mask.author_subject === mySubject ? MINE : OTHERS)
    }
    const now = stroke.current?.bitmap ?? (drawn ? decodeRuns(drawn, rows * columns) : null)
    if (now) fill(image, now, PAINTING)
    ctx.putImageData(image, 0, 0)
  }, [columns, rows, masks, draft.maskId, mySubject, key, drawn])
  const end = useCallback(() => {
    const done = stroke.current
    stroke.current = null
    if (done) onStroke(done.slice, encodeRuns(done.bitmap))
  }, [onStroke])
  // The arrow keys can change the slice in the middle of a stroke: it stays on its own slice.
  const endRef = useRef(end)
  useEffect(() => { endRef.current = end }, [end])
  // Before the draw effect below, so the new slice is never drawn with the old stroke.
  useLayoutEffect(() => () => endRef.current(), [key])
  useLayoutEffect(draw, [draw])

  const onPointerDown = (e: PointerEvent) => {
    if (!tool || e.button !== 0) return
    e.stopPropagation()
    const at = toNative(e)
    if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return
    e.currentTarget.setPointerCapture(e.pointerId)
    stroke.current = { slice, bitmap: decodeRuns(drawn ?? [], rows * columns), last: at }
    brush(stroke.current.bitmap, slice, at, at, tool.diameter, tool.erase)
    draw()
  }
  const onPointerMove = (e: PointerEvent) => {
    if (!tool) return
    const at = toNative(e)
    if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return
    setPointer(at)
    const now = stroke.current
    if (!now) return
    e.stopPropagation()
    brush(now.bitmap, slice, now.last, at, tool.diameter, tool.erase)
    now.last = at
    draw()
  }
  const onWheel = (e: WheelEvent) => {
    if (stroke.current) e.stopPropagation()
  }

  return (
    <>
      <canvas
        ref={canvasRef}
        width={columns}
        height={rows}
        data-testid="lesion-layer"
        className={`absolute inset-0 h-full w-full [image-rendering:pixelated] ${tool ? 'touch-none' : 'pointer-events-none'}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onPointerLeave={() => setPointer(null)}
        onWheel={onWheel}
      />
      {tool && pointer ? (
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox={`0 0 ${columns} ${rows}`}
          preserveAspectRatio="none"
          aria-hidden
        >
          <circle
            cx={pointer.x}
            cy={pointer.y}
            r={tool.diameter / 2}
            fill="none"
            stroke={tool.erase ? '#ffffff' : '#f472b6'}
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      ) : null}
    </>
  )
}
