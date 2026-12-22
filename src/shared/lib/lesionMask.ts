import type { LesionMask, LesionMaskSlice } from '../api/lesionMasks'

/** Runs over a slice read row by row: start, length, start, length … (what the server keeps). */
export type Runs = readonly number[]

export type SliceRef = { sopInstanceUid: string; frameIndex: number; rows: number; columns: number; seriesUid: string }

/** A lesion being painted. Never changed in place, so an earlier one is an undo step. */
export type LesionDraft = {
  /** The kept marking being corrected; null for a new one. */
  maskId: string | null
  revision: number
  label: string
  /** The one series this lesion is on; null until the first voxel. */
  seriesUid: string | null
  slices: ReadonlyMap<string, LesionMaskSlice>
}

export const EMPTY_DRAFT: LesionDraft = { maskId: null, revision: 0, label: '', seriesUid: null, slices: new Map() }

/** Painting is for sectional images; a radiograph has one plane and keeps the 2D marks. */
export const canPaint = (modality?: string | null) => ['MR', 'CT'].includes((modality ?? '').trim().toUpperCase())

export const sliceKey = (sop: string, frame: number) => `${sop}#${frame}`

export function encodeRuns(bitmap: Uint8Array): number[] {
  const runs: number[] = []
  let start = -1
  for (let i = 0; i <= bitmap.length; i++) {
    const on = i < bitmap.length && bitmap[i] === 1
    if (on && start < 0) start = i
    else if (!on && start >= 0) {
      runs.push(start, i - start)
      start = -1
    }
  }
  return runs
}

export function decodeRuns(runs: Runs, size: number): Uint8Array {
  const bitmap = new Uint8Array(size)
  for (let i = 0; i + 1 < runs.length; i += 2) bitmap.fill(1, runs[i]!, runs[i]! + runs[i + 1]!)
  return bitmap
}

type Point = { x: number; y: number }

/**
 * Paints (or erases) every voxel whose centre lies under the brush on its way from ``from`` to
 * ``to``; the voxel under the pointer always counts. Pixel (0, 0) covers x and y from 0 to 1.
 */
export function brush(
  bitmap: Uint8Array,
  size: { rows: number; columns: number },
  from: Point,
  to: Point,
  diameter: number,
  erase = false,
): void {
  const value = erase ? 0 : 1
  const { rows, columns } = size
  const r = diameter / 2
  const dx = to.x - from.x
  const dy = to.y - from.y
  const length2 = dx * dx + dy * dy
  const x0 = Math.max(0, Math.floor(Math.min(from.x, to.x) - r))
  const x1 = Math.min(columns - 1, Math.ceil(Math.max(from.x, to.x) + r))
  const y0 = Math.max(0, Math.floor(Math.min(from.y, to.y) - r))
  const y1 = Math.min(rows - 1, Math.ceil(Math.max(from.y, to.y) + r))
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5 - from.x
      const py = y + 0.5 - from.y
      const along = length2 ? Math.min(1, Math.max(0, (px * dx + py * dy) / length2)) : 0
      if ((px - along * dx) ** 2 + (py - along * dy) ** 2 <= r * r) bitmap[y * columns + x] = value
    }
  }
  const cx = Math.floor(to.x)
  const cy = Math.floor(to.y)
  if (cx >= 0 && cy >= 0 && cx < columns && cy < rows) bitmap[cy * columns + cx] = value
}

/** The draft with this slice's voxels replaced; an emptied slice leaves the lesion. */
export function withSlice(draft: LesionDraft, slice: SliceRef, runs: number[]): LesionDraft {
  const slices = new Map(draft.slices)
  const key = sliceKey(slice.sopInstanceUid, slice.frameIndex)
  if (runs.length) {
    slices.set(key, {
      sop_instance_uid: slice.sopInstanceUid,
      frame_index: slice.frameIndex,
      rows: slice.rows,
      columns: slice.columns,
      runs,
    })
  } else slices.delete(key)
  // A kept lesion stays on its series; a new one may start over elsewhere once it is empty.
  const seriesUid = slices.size || draft.maskId ? (draft.seriesUid ?? slice.seriesUid) : null
  return { ...draft, slices, seriesUid }
}

export function draftOf(mask: LesionMask): LesionDraft {
  return {
    maskId: mask.mask_id,
    revision: mask.revision,
    label: mask.label,
    seriesUid: mask.series_instance_uid,
    slices: new Map(mask.slices.map((s) => [sliceKey(s.sop_instance_uid, s.frame_index), s])),
  }
}

/** Slice to open for a kept lesion: the one with the most voxels. */
export function largestSlice(mask: LesionMask): LesionMaskSlice {
  const area = (s: LesionMaskSlice) => s.runs.reduce((n, v, i) => (i % 2 ? n + v : n), 0)
  return mask.slices.reduce((best, s) => (area(s) > area(best) ? s : best))
}

/** Volume in cm³, in mm³ below 0.1 cm³ where cm³ would round the lesion away. */
export function volumeText(mm3: number, locale: string): string {
  const [value, unit, digits] = mm3 < 100 ? [mm3, 'mm³', 1] : [mm3 / 1000, 'cm³', 2]
  const number = new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)
  return `${number} ${unit}`
}
