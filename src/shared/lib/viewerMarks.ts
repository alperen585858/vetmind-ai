import type { ViewerMark, ViewerMarkInput } from '../api/marks'
import { computeCordLesion, CORD_POINT_COUNT } from './cordLesion'
import { computeVhs, VHS_POINT_COUNT, type Point, type VhsSpecies } from './vhs'

/** Slice a mark belongs to: the SOP and, for multi-frame files, the frame. */
export type MarkSlice = { sopInstanceUid: string; frameIndex?: number | null }

/** Shorter than this (native pixels) is a click, not a measurement: nothing is kept. */
export const MIN_DISTANCE_PX = 4

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d
const at = (slice: MarkSlice) => ({ sop_instance_uid: slice.sopInstanceUid, frame_index: slice.frameIndex ?? 0 })

/** Finished distance line; ``label`` is what the viewer showed (mm, or px when uncalibrated). */
export function distanceMark(slice: MarkSlice, a: Point, b: Point, mm: number | null, label: string): ViewerMarkInput | null {
  if (Math.hypot(b.x - a.x, b.y - a.y) < MIN_DISTANCE_PX) return null
  return { kind: 'distance', ...at(slice), points: [a, b], value: mm == null ? null : round(mm), unit: mm == null ? null : 'mm', label }
}

export function angleMark(slice: MarkSlice, a: Point, b: Point, c: Point, degrees: number | null): ViewerMarkInput | null {
  if (degrees == null) return null
  return { kind: 'angle', ...at(slice), points: [a, b, c], value: round(degrees), unit: 'deg', label: `${degrees.toFixed(1)}°` }
}

/** All six VHS points placed: the score as the VHS tool computed it. */
export function vhsMark(slice: MarkSlice, points: Point[], species: VhsSpecies, spacing?: [number, number]): ViewerMarkInput | null {
  if (points.length !== VHS_POINT_COUNT) return null
  const result = computeVhs(points, species, spacing)
  if (!result) return null
  return { kind: 'vhs', ...at(slice), points, value: round(result.vhs), unit: 'vhs', label: `VHS ${result.vhs.toFixed(1)}` }
}

/** All four cord points placed: lesion length in L2 body lengths. */
export function cordMark(slice: MarkSlice, points: Point[], spacing?: [number, number]): ViewerMarkInput | null {
  if (points.length !== CORD_POINT_COUNT) return null
  const result = computeCordLesion(points, spacing)
  if (!result) return null
  return { kind: 'cord', ...at(slice), points, value: round(result.ratio, 2), unit: 'ratio', label: `${result.ratio.toFixed(2)} × L2` }
}

export function arrowMark(slice: MarkSlice, tip: Point, color: 'yellow' | 'cyan' | 'red'): ViewerMarkInput {
  return { kind: 'arrow', ...at(slice), points: [tip], value: null, unit: null, label: '', color }
}

/** Marks drawn on this slice. */
export function marksOnSlice(marks: readonly ViewerMark[], slice: MarkSlice | null | undefined): ViewerMark[] {
  if (!slice) return []
  const frame = slice.frameIndex ?? 0
  return marks.filter((m) => m.sop_instance_uid === slice.sopInstanceUid && (m.frame_index ?? 0) === frame)
}
